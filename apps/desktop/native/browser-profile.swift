import AppKit
import WebKit

private let hostLengthLimit = 255
private let sitePreferenceLimit = 128
private let safariVersionLengthLimit = 16
private let safariVersionPartLimit = 4
private let minimumSafariVersionParts = 2
private let maximumSafariVersionParts = 3

struct BrowserRules: Codable {
    static let initial = ["browse":"allow", "download":"allow", "upload":"ask", "camera":"ask", "microphone":"ask", "tools":"allow", "debug":"allow"]
    var settings = initial
    var sites: [String: [String: String]] = [:]
    var askLocation = true
    var directory: String?

    static func origin(_ url: URL?) -> String? {
        guard let url, url.user == nil, url.password == nil,
              let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = url.host?.lowercased(), !host.isEmpty, host.count <= hostLengthLimit else { return nil }
        var value = scheme + "://" + host
        if let port = url.port, port != (["https":443, "http":80][scheme] ?? -1) {
            guard port > 0, port <= Int(UInt16.max) else { return nil }
            value += ":\(port)"
        }
        return value
    }

    static func normalized(_ raw: String) -> String? {
        guard let url = URL(string: raw), url.query == nil, url.fragment == nil,
              ["", "/"].contains(url.path), !raw.contains("*") else { return nil }
        return origin(url)
    }

    mutating func set(origin raw: String, key: String, value: String) -> Bool {
        guard Self.initial[key] != nil, ["ask", "allow", "block", "inherit"].contains(value) else { return false }
        if raw.isEmpty {
            guard value != "inherit" else { return false }
            settings[key] = value
            return true
        }
        guard let site = Self.normalized(raw), sites.count < sitePreferenceLimit || sites[site] != nil else { return false }
        var current = sites[site] ?? [:]
        current[key] = value
        if value == "inherit" { current.removeValue(forKey: key) }
        if current.isEmpty {
            sites.removeValue(forKey: site)
            return true
        }
        sites[site] = current
        return true
    }

    func decision(_ permission: String, at url: URL?) -> String {
        guard let site = Self.origin(url) else { return "block" }
        let local = sites[site]
        if local?["browse"] == "block" || (local?["browse"] == nil && settings["browse"] == "block") { return "block" }
        return local?[permission] ?? settings[permission] ?? "block"
    }
}

@MainActor
final class BrowserProfile {
    static private(set) var current: BrowserProfile?
    let store: UserDefaults
    private(set) var rules: BrowserRules
    let extensions: BrowserExtensions
    let downloads: BrowserTransfers
    private let pages = NSHashTable<BrowserAccess>.weakObjects()
    var folder: URL {
        if let path = rules.directory { return URL(fileURLWithPath: path, isDirectory: true) }
        return FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads")
    }
    private init(profile: UUID) {
        let preferences = UserDefaults(suiteName: "ai.solir.browser." + profile.uuidString) ?? .standard
        store = preferences
        rules = preferences.data(forKey: "rules").flatMap { try? JSONDecoder().decode(BrowserRules.self, from: $0) } ?? BrowserRules()
        downloads = BrowserTransfers(store: preferences)
        extensions = BrowserExtensions(id: profile, store: preferences)
        downloads.changed = { [weak self] in self?.publish() }
        extensions.changed = { [weak self] in self?.publish() }
    }

    private static let defaultSafariApplicationName: String = {
        let bundleVersion = NSWorkspace.shared
            .urlForApplication(withBundleIdentifier: "com.apple.Safari")
            .flatMap(Bundle.init(url:))?
            .object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        return safariApplicationName(
            bundleVersion: bundleVersion,
            osVersion: ProcessInfo.processInfo.operatingSystemVersion
        )
    }()

    nonisolated static func normalizedSafariVersion(_ raw: String?) -> String? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty, trimmed.count <= safariVersionLengthLimit else { return nil }
        let parts = trimmed.split(separator: ".", omittingEmptySubsequences: false)
        guard (minimumSafariVersionParts...maximumSafariVersionParts).contains(parts.count),
              parts.allSatisfy({ part in
                  !part.isEmpty && part.count <= safariVersionPartLimit && part.allSatisfy({ $0.isASCII && $0.isNumber })
              })
        else { return nil }
        return trimmed
    }

    nonisolated static func safariApplicationName(
        bundleVersion: String?,
        osVersion: OperatingSystemVersion
    ) -> String {
        if let version = normalizedSafariVersion(bundleVersion) {
            return "Version/\(version) Safari/605.1.15"
        }
        let major = max(1, osVersion.majorVersion)
        let minor = max(0, osVersion.minorVersion)
        return "Version/\(major).\(minor) Safari/605.1.15"
    }

    static func makeConfiguration(
        dataStore: WKWebsiteDataStore,
        extensionController: WKWebExtensionController?
    ) -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        config.applicationNameForUserAgent = defaultSafariApplicationName
        config.websiteDataStore = dataStore
        config.webExtensionController = extensionController
        return config
    }

    static func webConfiguration(_ id: UUID, preview: Bool) -> WKWebViewConfiguration {
        if preview {
            return makeConfiguration(dataStore: .nonPersistent(), extensionController: nil)
        }
        let profile = current ?? BrowserProfile(profile: id)
        current = profile
        return makeConfiguration(
            dataStore: WKWebsiteDataStore(forIdentifier: id),
            extensionController: profile.extensions.controller
        )
    }

    static func configuration(_ id: UUID, preview: Bool) -> UnsafeMutableRawPointer {
        Unmanaged.passRetained(webConfiguration(id, preview: preview)).toOpaque()
    }

    func attach(_ access: BrowserAccess) {
        pages.add(access)
        extensions.restore()
    }

    func detach(_ access: BrowserAccess) {
        pages.remove(access)
        extensions.revoke(access)
        downloads.stop(access)
    }

    private var revision = 0
    func publish() {
        revision += 1
        let data: [String:Any] = [
            "revision":revision,
            "type":"browserProfile", "directory":folder.path, "askLocation":rules.askLocation,
            "defaults":rules.settings, "sites":rules.sites,
            "downloads":downloads.records, "extensions":extensions.records,
            "extensionBusy":extensions.busy
        ]
        for page in pages.allObjects where page.user() { page.report(data) }
    }

    private func update(_ next: BrowserRules) throws {
        let data = try JSONEncoder().encode(next)
        store.set(data, forKey: "rules")
        rules = next
        for page in pages.allObjects { page.applyRules() }
        downloads.recheck()
        publish()
    }

    private func chooseDirectory(_ page: BrowserAccess) {
        guard let window = page.windowReady else { return page.fail("busy") }
        let picker = NSOpenPanel()
        picker.canChooseDirectories = true
        picker.canChooseFiles = false
        picker.canCreateDirectories = true
        picker.directoryURL = folder
        picker.beginSheetModal(for: window) { [weak page] response in
            guard let page, page.user() else { return }
            guard response == .OK, let url = picker.url?.resolvingSymlinksInPath() else { return self.publish() }
            guard FileManager.default.isWritableFile(atPath: url.path) else { return page.fail("directory") }
            var next = self.rules
            next.directory = url.path
            do { try self.update(next) } catch { page.fail("directory") }
        }
    }

    func handle(_ raw: String, from page: BrowserAccess) {
        guard page.user(), let request = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String:Any], let kind = request["kind"] as? String else { return }
        let id = request["id"] as? String ?? ""
        let action = request["action"] as? String ?? ""
        switch kind {
        case "inspect": publish()
        case "chooseDirectory": chooseDirectory(page)
        case "revealDirectory": NSWorkspace.shared.open(folder)
        case "clearFinished": downloads.clearFinished()
        case "transfer": downloads.control(id: id, action: action, page: page)
        case "addExtension": extensions.add(from: page)
        case "extension": extensions.control(id: id, action: action, from: page)
        case "extensionStore": extensions.storePage()
        default: changeSettings(kind, request: request, page: page)
        }
    }

    private func changeSettings(_ kind: String, request: [String:Any], page: BrowserAccess) {
        var next = rules
        let origin = request["origin"] as? String ?? ""
        switch kind {
        case "askLocation":
            guard let enabled = request["enabled"] as? Bool else { return }
            next.askLocation = enabled
        case "setPermission":
            guard let permission = request["permission"] as? String, let value = request["value"] as? String,
                  next.set(origin: origin, key: permission, value: value) else { return page.fail("site") }
        case "removeSite":
            guard let site = BrowserRules.normalized(origin) else { return page.fail("site") }
            next.sites.removeValue(forKey: site)
        default: return page.fail("site")
        }
        do { try update(next) } catch { page.fail("site") }
    }
}

@_cdecl("solir_browser_configuration")
func browserConfiguration(_ bytes: UnsafeRawPointer, _ preview: Bool) -> UnsafeMutableRawPointer? {
    let id = UUID(uuid: bytes.loadUnaligned(as: uuid_t.self))
    if Thread.isMainThread {
        let address = MainActor.assumeIsolated {
            UInt(bitPattern: BrowserProfile.configuration(id, preview: preview))
        }
        return UnsafeMutableRawPointer(bitPattern: address)
    }
    return DispatchQueue.main.sync { BrowserProfile.configuration(id, preview: preview) }
}
