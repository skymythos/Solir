import AppKit
import Security
import UniformTypeIdentifiers
import WebKit

private let extensionScanLimit = 64
private let installedExtensionLimit = 32
private let extensionNameLimit = 100

private enum ExtensionAction: String {
    case run, enable, pin, unpin, disable, remove
}

private struct BrowserExtensionRecord: Codable {
    let id: String
    let name: String
    let version: String
    let publisher: String
    let signature: String
    let location: URL
    let permissions: [String]
    var enabled: Bool
    var pinned: Bool

    func display(loaded: Bool) -> [String:Any] {
        ["id":id, "name":name, "version":version, "publisher":publisher, "permissions":permissions,
         "enabled":enabled, "pinned":pinned, "loaded":loaded]
    }
}

private enum ExtensionIssue: Error {
    case unsupported, signature, changed, unavailable
}

private struct SignedExtension: Sendable {
    let publisher: String
    let signature: String
    let url: URL

    static func locate(_ selected: URL) async throws -> SignedExtension {
        try await Task.detached(priority: .utility) {
            let resolved = selected.resolvingSymlinksInPath()
            guard resolved.pathExtension == "app", let plugins = Bundle(url: resolved)?.builtInPlugInsURL else {
                return try verify(resolved)
            }
            let candidates = try FileManager.default.contentsOfDirectory(at: plugins, includingPropertiesForKeys: nil)
            let matches = candidates.prefix(extensionScanLimit).filter { isSafariExtension($0) }
            guard matches.count == 1, let item = matches.first else { throw ExtensionIssue.unsupported }
            return try verify(item.resolvingSymlinksInPath())
        }.value
    }

    static func isSafariExtension(_ url: URL) -> Bool {
        guard url.pathExtension == "appex",
              let info = Bundle(url: url)?.object(forInfoDictionaryKey: "NSExtension") as? [String:Any] else { return false }
        return info["NSExtensionPointIdentifier"] as? String == "com.apple.Safari.web-extension"
    }

    private static func verify(_ url: URL) throws -> SignedExtension {
        guard url.isFileURL, isSafariExtension(url) else { throw ExtensionIssue.unsupported }
        var code: SecStaticCode?
        var details: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSStrictValidate | kSecCSCheckAllArchitectures).union([.noNetworkAccess,.checkTrustedAnchors])
        guard SecStaticCodeCreateWithPath(url as CFURL, [], &code) == errSecSuccess, let code,
              SecStaticCodeCheckValidity(code, flags, nil) == errSecSuccess,
              SecCodeCopySigningInformation(code, SecCSFlags(rawValue: kSecCSSigningInformation), &details) == errSecSuccess,
              let info = details as? [String:Any], let team = info[kSecCodeInfoTeamIdentifier as String] as? String,
              let signature = info[kSecCodeInfoUnique as String] as? Data else { throw ExtensionIssue.signature }
        return SignedExtension(publisher: team, signature: signature.base64EncodedString(), url: url)
    }
}

@MainActor
final class BrowserExtensions: NSObject, WKWebExtensionControllerDelegate {
    private let store: UserDefaults
    private var items: [BrowserExtensionRecord]
    private var loaded: [String: WKWebExtensionContext] = [:]
    private var restoring = false
    private var restored = false
    private weak var popup: NSPopover?
    private weak var popupContext: WKWebExtensionContext?
    private let granted = NSMapTable<WKWebExtensionContext, BrowserAccess>.weakToWeakObjects()
    private(set) var busy = false
    let controller: WKWebExtensionController
    var changed: (() -> Void)?
    var records: [[String:Any]] { items.map { $0.display(loaded: loaded[$0.id] != nil) } }

    init(id: UUID, store: UserDefaults) {
        self.store = store
        self.items = store.data(forKey: "extensions").flatMap { try? JSONDecoder().decode([BrowserExtensionRecord].self, from: $0) } ?? []
        let config = WKWebExtensionController.Configuration(identifier: id)
        config.defaultWebsiteDataStore = WKWebsiteDataStore(forIdentifier: id)
        controller = WKWebExtensionController(configuration: config)
        super.init()
        controller.delegate = self
    }

    func restore() {
        guard !restoring, !restored else { return }
        restoring = true
        busy = true
        Task {
            defer { self.restoring = false; self.restored = true; self.finish() }
            for item in self.items where item.enabled {
                do { try await self.enable(item) } catch { self.disableRecord(item.id) }
            }
        }
    }

    func permits(_ context: WKWebExtensionContext, in page: BrowserAccess) -> Bool {
        loaded[context.uniqueIdentifier] === context && granted.object(forKey: context) === page
    }

    func revoke(_ page: BrowserAccess) {
        for context in loaded.values where granted.object(forKey: context) === page {
            revoke(context)
        }
    }

    private func revoke(_ context: WKWebExtensionContext) {
        guard let page = granted.object(forKey: context) else { return }
        granted.removeObject(forKey: context)
        if popupContext === context {
            popup?.performClose(nil)
            popupContext = nil
        }
        context.clearUserGesture(in: page)
        context.didCloseTab(page)
    }

    private func perform(_ context: WKWebExtensionContext, in page: BrowserAccess) {
        guard page.toolsAllowed else { return page.fail("denied") }
        if !permits(context, in: page) {
            revoke(context)
            granted.setObject(page, forKey: context)
            context.didOpenTab(page)
        }
        guard context.action(for: page)?.isEnabled == true else {
            revoke(context)
            return page.fail("action")
        }
        context.performAction(for: page)
    }

    func storePage() {
        if let url = URL(string: "https://apps.apple.com/us/mac/story/id1377753262") { NSWorkspace.shared.open(url) }
    }

    private static func permissions(_ extensionInfo: WKWebExtension) -> [String] {
        let supported: Set<String> = ["activeTab","storage","scripting","alarms","menus","contextMenus"]
        return extensionInfo.requestedPermissions.map(\.rawValue).filter { supported.contains($0) }.sorted()
    }

    private func load(_ item: BrowserExtensionRecord, _ info: WKWebExtension) throws {
        guard item.permissions == Self.permissions(info) else { throw ExtensionIssue.changed }
        let context = WKWebExtensionContext(for: info)
        context.uniqueIdentifier = item.id
        context.hasAccessToPrivateData = false
        context.grantedPermissionMatchPatterns = [:]
        context.grantedPermissions = [:]
        for permission in item.permissions {
            context.setPermissionStatus(.grantedExplicitly, for: WKWebExtension.Permission(rawValue: permission))
        }
        try controller.load(context)
        loaded[item.id] = context
    }

    private func enable(_ item: BrowserExtensionRecord, from page: BrowserAccess? = nil) async throws {
        let source = try await SignedExtension.locate(item.location)
        guard source.publisher == item.publisher, source.signature == item.signature,
              let bundle = Bundle(url: source.url) else { throw ExtensionIssue.changed }
        let info = try await WKWebExtension(appExtensionBundle: bundle)
        if let page, !page.user() { throw ExtensionIssue.unavailable }
        try load(item, info)
    }

    func add(from page: BrowserAccess) {
        guard !busy, items.count < installedExtensionLimit, let window = page.windowReady else { return page.fail("busy") }
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.applicationBundle, UTType(filenameExtension: "appex")].compactMap { $0 }
        panel.allowsMultipleSelection = false
        busy = true
        changed?()
        panel.beginSheetModal(for: window) { [weak page] response in
            guard response == .OK, let path = panel.url, let page, page.user() else { return self.finish() }
            Task {
                defer { self.finish() }
                do { try await self.review(path, page: page) } catch { page.fail("extension") }
            }
        }
    }

    private func review(_ path: URL, page: BrowserAccess) async throws {
        let source = try await SignedExtension.locate(path)
        guard let bundle = Bundle(url: source.url),
              !items.contains(where: { $0.location == source.url || $0.signature == source.signature }) else { throw ExtensionIssue.unavailable }
        let info = try await WKWebExtension(appExtensionBundle: bundle)
        let name = String((info.displayName ?? source.url.lastPathComponent).prefix(extensionNameLimit))
        let permissions = Self.permissions(info)
        guard let window = page.windowReady, let text = BrowserPrompts.current else { throw ExtensionIssue.unavailable }
        let alert = NSAlert()
        alert.messageText = text.enablePrompt.replacingOccurrences(of: "{{name}}", with: name)
        let team = text.publisher.replacingOccurrences(of: "{{id}}", with: source.publisher)
        alert.informativeText = [source.url.path, team, permissions.joined(separator: ", "), text.pageAccess].joined(separator: "\n")
        alert.addButton(withTitle: text.cancel)
        alert.addButton(withTitle: text.enableExtension)
        guard await alert.beginSheetModal(for: window) == .alertSecondButtonReturn, page.user() else { return }
        let item = BrowserExtensionRecord(id: UUID().uuidString, name: name, version: info.displayVersion ?? "", publisher: source.publisher, signature: source.signature, location: source.url, permissions: permissions, enabled: true, pinned: false)
        try await enable(item, from: page)
        items.append(item)
    }

    private func disableRecord(_ id: String) {
        guard let index = items.firstIndex(where: { $0.id == id }) else { return }
        items[index].enabled = false
    }

    private func finish() {
        busy = false
        if let data = try? JSONEncoder().encode(items) { store.set(data, forKey: "extensions") }
        changed?()
    }

    func control(id: String, action rawAction: String, from page: BrowserAccess) {
        guard let action = ExtensionAction(rawValue: rawAction) else { return }
        guard !busy, let index = items.firstIndex(where: { $0.id == id }) else { return page.fail("busy") }
        let item = items[index]
        if action == .run {
            guard let context = loaded[id] else { return page.fail("action") }
            page.requestTools { [weak page] allowed in
                guard let page, page.user(), self.loaded[id] === context else { return }
                guard allowed else { return page.fail("denied") }
                self.perform(context, in: page)
            }
            return
        }
        if action == .enable, !item.enabled {
            busy = true
            changed?()
            Task {
                defer { self.finish() }
                do {
                    try await self.enable(item, from: page)
                    self.items[index].enabled = true
                } catch { page.fail("extension") }
            }
            return
        }
        defer { finish() }
        if action == .pin || action == .unpin {
            items[index].pinned = action == .pin
            return
        }
        guard action == .disable || action == .remove else { return }
        if let context = loaded[id] {
            revoke(context)
            do { try controller.unload(context) } catch { return page.fail("extension") }
            loaded.removeValue(forKey: id)
        }
        if action == .remove { items.remove(at: index); return }
        disableRecord(id)
    }

    func webExtensionController(_ controller: WKWebExtensionController, presentActionPopup action: WKWebExtension.Action, for context: WKWebExtensionContext, completionHandler: @escaping (Error?) -> Void) {
        guard let page = granted.object(forKey: context), page.toolsAllowed, let web = page.view,
              action.associatedTab == nil || action.associatedTab === page,
              let popover = action.popupPopover, permits(context, in: page) else { return completionHandler(ExtensionIssue.unavailable) }
        popup?.performClose(nil)
        popupContext = context
        popup = popover
        popover.behavior = .transient
        popover.show(relativeTo: NSRect(x: max(0,web.bounds.width - 48), y: 0, width: 24, height: 8), of: web, preferredEdge: .maxY)
        completionHandler(nil)
    }
}
