import AppKit
import SwiftUI
import WebKit

/// Custom `solir://app/*` URL scheme handler serving embedded `@solir/canvas` static assets
/// directly from the macOS `.app` bundle with zero TCP ports exposed (INV-03).
final class SolirMacOSSchemeHandler: NSObject, WKURLSchemeHandler {
    private let staticRoot: URL?

    override init() {
        self.staticRoot = Self.resolveStaticRoot()
        super.init()
    }

    private static func resolveStaticRoot() -> URL? {
        if let bundled = Bundle.main.resourceURL?.appendingPathComponent("canvas-dist"),
           FileManager.default.fileExists(atPath: bundled.path) {
            return bundled
        }
        if let envDist = ProcessInfo.processInfo.environment["SOLIR_CANVAS_DIST"],
           !envDist.isEmpty,
           FileManager.default.fileExists(atPath: envDist) {
            return URL(fileURLWithPath: envDist)
        }
        let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        let bundleParent = Bundle.main.bundleURL.deletingLastPathComponent()
        let candidates = [
            cwd.appendingPathComponent("apps/canvas/dist"),
            cwd.appendingPathComponent("../../apps/canvas/dist").standardizedFileURL,
            bundleParent.appendingPathComponent("apps/canvas/dist"),
        ]
        return candidates.first { FileManager.default.fileExists(atPath: $0.path) }
    }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, let root = staticRoot else {
            urlSchemeTask.didFailWithError(NSError(domain: "SolirScheme", code: 404))
            return
        }
        var rel = url.path
        if rel.isEmpty || rel == "/" {
            rel = "/index.html"
        }
        let cleanRel = rel.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        var fileURL = root.appendingPathComponent(cleanRel).standardizedFileURL
        // Defense-in-Depth: never allow `solir://` traversal outside `staticRoot`.
        if !fileURL.path.hasPrefix(root.path) || !FileManager.default.fileExists(atPath: fileURL.path) {
            fileURL = root.appendingPathComponent("index.html")
        }
        guard let data = try? Data(contentsOf: fileURL) else {
            urlSchemeTask.didFailWithError(NSError(domain: "SolirScheme", code: 404))
            return
        }
        let mime = Self.mimeType(for: fileURL.pathExtension)
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": mime,
                "Content-Length": "\(data.count)",
                "Cache-Control": "no-cache",
            ]
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private static func mimeType(for ext: String) -> String {
        switch ext.lowercased() {
        case "html": return "text/html"
        case "js", "mjs": return "application/javascript"
        case "css": return "text/css"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "json": return "application/json"
        default: return "application/octet-stream"
        }
    }
}

/// Thread-safe in-memory binary blob cache for macOS `CacheModule` (`cache.get/put/evict`).
final class SolirMacOSBlobCache: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: Data] = [:]

    func get(_ handle: String) -> Data? {
        lock.lock()
        defer { lock.unlock() }
        return entries[handle]
    }

    func put(_ handle: String, data: Data) {
        lock.lock()
        defer { lock.unlock() }
        entries[handle] = data
    }

    func evict(_ handle: String) {
        lock.lock()
        defer { lock.unlock() }
        entries.removeValue(forKey: handle)
    }
}

// MARK: - L0 Single-Channel `solirBridge` Envelope & Command Parser

enum SolirApprovalRiskLevel: String, Sendable {
    case low
    case medium
    case high
    case critical
}

struct SolirApprovalPromptPayload: Sendable {
    let riskLevel: SolirApprovalRiskLevel
    let challengeHash: String
    let nonce: String
    let targetResource: String

    static func parse(_ dict: [String: Any]) -> SolirApprovalPromptPayload? {
        guard let challengeHash = dict["challengeHash"] as? String,
              let nonce = dict["nonce"] as? String else {
            return nil
        }
        let riskLevel: SolirApprovalRiskLevel
        if let rawRiskAny = dict["riskLevel"] {
            guard let rawRisk = rawRiskAny as? String,
                  let parsed = SolirApprovalRiskLevel(rawValue: rawRisk) else {
                return nil
            }
            riskLevel = parsed
        } else {
            riskLevel = .high
        }
        let targetResource: String
        if let rawResourceAny = dict["targetResource"] {
            guard let rawResource = rawResourceAny as? String else { return nil }
            targetResource = rawResource
        } else {
            targetResource = "Solir Action"
        }
        return SolirApprovalPromptPayload(
            riskLevel: riskLevel,
            challengeHash: challengeHash,
            nonce: nonce,
            targetResource: targetResource
        )
    }
}

/// Non-empty, trimmed filesystem path validated once at the L0 `solirBridge` boundary.
struct SolirNonEmptyPath: Sendable {
    let rawValue: String

    init?(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        self.rawValue = trimmed
    }
}

enum SolirHostAppParseResult: Sendable {
    case valid(SolirHostApp?)
    case invalid(String)
}

enum SolirHostApp: String, Sendable {
    case cursor
    case vscode
    case zed
    case windsurf
    case antigravity
    case xcode
    case ghostty
    case iterm2
    case warp
    case terminal
    case finder

    var bundleName: String? {
        switch self {
        case .cursor: return "Cursor.app"
        case .vscode: return "Visual Studio Code.app"
        case .zed: return "Zed.app"
        case .windsurf: return "Windsurf.app"
        case .antigravity: return "Antigravity.app"
        case .xcode: return "Xcode.app"
        case .ghostty: return "Ghostty.app"
        case .iterm2: return "iTerm.app"
        case .warp: return "Warp.app"
        case .terminal: return "Terminal.app"
        case .finder: return nil
        }
    }

    var bundleIdentifier: String? {
        switch self {
        case .cursor: return "com.todesktop.230313mzl4w4u92"
        case .vscode: return "com.microsoft.VSCode"
        case .zed: return "dev.zed.Zed"
        case .windsurf: return "com.exafunction.windsurf"
        case .antigravity: return "com.google.antigravity"
        case .xcode: return "com.apple.dt.Xcode"
        case .ghostty: return "com.mitchellh.ghostty"
        case .iterm2: return "com.googlecode.iterm2"
        case .warp: return "dev.warp.Warp-Stable"
        case .terminal: return "com.apple.Terminal"
        case .finder: return nil
        }
    }

    static func parseOptional(_ rawAny: Any?) -> SolirHostAppParseResult {
        guard let rawAny, !(rawAny is NSNull) else {
            return .valid(nil)
        }
        guard let raw = rawAny as? String else {
            return .invalid("Invalid app argument for file.openInHost")
        }
        let normalized = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if normalized.isEmpty {
            return .valid(nil)
        }
        guard let parsed = SolirHostApp(rawValue: normalized) else {
            return .invalid("Unsupported host application: \(raw)")
        }
        return .valid(parsed)
    }

    func resolveApplicationURL() -> URL? {
        if let bundleName {
            let userApps = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Applications")
                .path
            let roots = [
                "/Applications",
                userApps,
                "/System/Applications",
                "/System/Applications/Utilities",
            ]
            for root in roots {
                let candidate = URL(fileURLWithPath: root).appendingPathComponent(bundleName)
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: candidate.path, isDirectory: &isDir),
                   isDir.boolValue {
                    return candidate
                }
            }
        }
        if let bundleIdentifier {
            return NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleIdentifier)
        }
        return nil
    }
}

enum SolirNativeCommand: Sendable {
    case cacheGet(handle: String)
    case cachePut(handle: String, data: Data)
    case cacheEvict(handle: String)
    case storageGetString(key: String)
    case storageSetString(key: String, value: String)
    case storageRemove(key: String)
    case filePickDirectory
    case fileOpenInHost(path: SolirNonEmptyPath, app: SolirHostApp?)
    case computerUseStatus
    case computerUseSetEnabled(enabled: Bool)
    case computerUseRequestPermissions
    case secureStorageHasKey(key: String)
    case secureStorageSetSecret(key: String, value: String)
    case secureStorageDeleteSecret(key: String)
    case hostUISetColorScheme(SolirColorScheme)
    case hostUICopyToClipboard(text: String)
    case hostUINotify(title: String, body: String)
    case linkSend(data: Data)
    case linkOnFrame
    case trustPublicKey
    case trustAuthorize(SolirApprovalPromptPayload)
}

enum SolirBridgeEnvelope: Sendable {
    case link(Data)
    case component(SolirComponentMessage)
    case native(cbId: String, command: SolirNativeCommand)
    case nativeError(cbId: String, message: String)

    /// Parses untrusted WKScriptMessage bodies ONCE at the L0 `solirBridge` boundary.
    static func parse(_ body: Any) -> SolirBridgeEnvelope? {
        guard let dict = body as? [String: Any],
              let channel = dict["channel"] as? String else {
            return nil
        }
        switch channel {
        case "link":
            guard let b64 = dict["frameBase64"] as? String,
                  let data = Data(base64Encoded: b64) else {
                return nil
            }
            return .link(data)
        case "component":
            guard let payload = dict["payload"] as? [String: Any],
                  let message = SolirComponentMessage.parse(payload) else {
                return nil
            }
            return .component(message)
        case "native":
            guard let cbId = dict["id"] as? String,
                  let method = dict["method"] as? String else {
                return nil
            }
            let args = dict["args"] as? [String: Any] ?? [:]
            return parseNativeCommand(cbId: cbId, method: method, args: args)
        default:
            return nil
        }
    }

    private static func parseNativeCommand(
        cbId: String,
        method: String,
        args: [String: Any]
    ) -> SolirBridgeEnvelope {
        switch method {
        case "cache.get":
            guard let handle = args["handle"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for cache.get")
            }
            return .native(cbId: cbId, command: .cacheGet(handle: handle))
        case "cache.put":
            guard let handle = args["handle"] as? String,
                  let b64 = args["bytesBase64"] as? String,
                  let data = Data(base64Encoded: b64) else {
                return .nativeError(cbId: cbId, message: "Invalid args for cache.put")
            }
            return .native(cbId: cbId, command: .cachePut(handle: handle, data: data))
        case "cache.evict":
            guard let handle = args["handle"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for cache.evict")
            }
            return .native(cbId: cbId, command: .cacheEvict(handle: handle))
        case "storage.getString":
            guard let key = args["key"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for storage.getString")
            }
            return .native(cbId: cbId, command: .storageGetString(key: key))
        case "storage.setString":
            guard let key = args["key"] as? String,
                  let value = args["value"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for storage.setString")
            }
            return .native(cbId: cbId, command: .storageSetString(key: key, value: value))
        case "storage.remove":
            guard let key = args["key"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for storage.remove")
            }
            return .native(cbId: cbId, command: .storageRemove(key: key))
        case "file.pickDirectory":
            return .native(cbId: cbId, command: .filePickDirectory)
        case "file.openInHost":
            guard let rawPath = args["path"] as? String,
                  let path = SolirNonEmptyPath(rawPath) else {
                return .nativeError(cbId: cbId, message: "file.openInHost requires a non-empty path")
            }
            switch SolirHostApp.parseOptional(args["app"]) {
            case .valid(let app):
                return .native(cbId: cbId, command: .fileOpenInHost(path: path, app: app))
            case .invalid(let message):
                return .nativeError(cbId: cbId, message: message)
            }
        case "computerUse.status":
            return .native(cbId: cbId, command: .computerUseStatus)
        case "computerUse.setEnabled":
            guard let enabled = args["enabled"] as? Bool else {
                return .nativeError(cbId: cbId, message: "Invalid args for computerUse.setEnabled")
            }
            return .native(cbId: cbId, command: .computerUseSetEnabled(enabled: enabled))
        case "computerUse.requestPermissions":
            return .native(cbId: cbId, command: .computerUseRequestPermissions)
        case "secureStorage.hasKey":
            guard let key = args["key"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for secureStorage.hasKey")
            }
            return .native(cbId: cbId, command: .secureStorageHasKey(key: key))
        case "secureStorage.setSecret":
            guard let key = args["key"] as? String,
                  let value = args["value"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for secureStorage.setSecret")
            }
            return .native(cbId: cbId, command: .secureStorageSetSecret(key: key, value: value))
        case "secureStorage.deleteSecret":
            guard let key = args["key"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for secureStorage.deleteSecret")
            }
            return .native(cbId: cbId, command: .secureStorageDeleteSecret(key: key))
        case "hostUI.setColorScheme":
            let pref: SolirColorScheme
            if let rawPrefAny = args["pref"] {
                guard let rawPref = rawPrefAny as? String,
                      let parsed = SolirColorScheme(rawValue: rawPref) else {
                    return .nativeError(cbId: cbId, message: "Invalid color scheme preference")
                }
                pref = parsed
            } else {
                pref = .system
            }
            return .native(cbId: cbId, command: .hostUISetColorScheme(pref))
        case "hostUI.copyToClipboard":
            guard let text = args["text"] as? String else {
                return .nativeError(cbId: cbId, message: "Invalid args for hostUI.copyToClipboard")
            }
            return .native(cbId: cbId, command: .hostUICopyToClipboard(text: text))
        case "hostUI.notify":
            let title: String
            if let rawTitle = args["title"] {
                guard let parsedTitle = rawTitle as? String else {
                    return .nativeError(cbId: cbId, message: "Invalid args for hostUI.notify")
                }
                title = parsedTitle
            } else {
                title = "Solir"
            }
            let body: String
            if let rawBody = args["body"] {
                guard let parsedBody = rawBody as? String else {
                    return .nativeError(cbId: cbId, message: "Invalid args for hostUI.notify")
                }
                body = parsedBody
            } else {
                body = ""
            }
            return .native(cbId: cbId, command: .hostUINotify(title: title, body: body))
        case "link.send":
            guard let b64 = args["frameBase64"] as? String,
                  let data = Data(base64Encoded: b64) else {
                return .nativeError(cbId: cbId, message: "Invalid args for link.send")
            }
            return .native(cbId: cbId, command: .linkSend(data: data))
        case "link.onFrame":
            return .native(cbId: cbId, command: .linkOnFrame)
        case "trust.publicKey":
            return .native(cbId: cbId, command: .trustPublicKey)
        case "trust.authorize":
            guard let promptDict = args["prompt"] as? [String: Any],
                  let prompt = SolirApprovalPromptPayload.parse(promptDict) else {
                return .nativeError(cbId: cbId, message: "Invalid args for trust.authorize")
            }
            return .native(cbId: cbId, command: .trustAuthorize(prompt))
        default:
            return .nativeError(cbId: cbId, message: "Unsupported native method: \(method)")
        }
    }
}

/// Full-bleed WKWebView hosting React 19 + `@solir/stave` over a SINGLE unified channel (`solirBridge`).
struct SolirDetailWebCanvas: NSViewRepresentable {
    let sidecar: SolirdSidecarManager
    let registry: SolirNativeComponentRegistry

    func makeCoordinator() -> Coordinator {
        Coordinator(sidecar: sidecar, registry: registry)
    }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(context.coordinator.schemeHandler, forURLScheme: "solir")
        // Single unified WKScriptMessageHandler channel carrying link, native, and component envelopes.
        config.userContentController.add(context.coordinator, name: "solirBridge")

        let initJS = """
        window.solirHost = 'macos-swiftui';
        window.solirPlatform = 'macos';
        window.solirRegisteredComponents = \(registry.registeredIdsJSON);
        window.solirCachedI18n = \(registry.i18n.cachedMetaJSON);
        (function(){
          var apply = function() {
            var root = document.documentElement;
            if (!root) return;
            if (!root.style.getPropertyValue('--solir-safe-top')) {
              root.style.setProperty('--solir-safe-top', '0px');
              root.style.setProperty('--solir-safe-left', '266px');
              root.style.setProperty('--solir-safe-right', '0px');
              root.style.setProperty('--solir-safe-bottom', '132px');
              root.style.setProperty('--solir-topbar-left-inset', '0px');
              root.style.setProperty('--solir-topbar-right-inset', '104px');
              root.style.setProperty('--solir-project-tabbar-height', '56px');
            }
          };
          apply();
          document.addEventListener('DOMContentLoaded', apply);
        })();
        """
        config.userContentController.addUserScript(
            WKUserScript(source: initJS, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.setValue(false, forKey: "drawsBackground")
        context.coordinator.attachWebView(webView)
        webView.load(URLRequest(url: URL(string: "solir://app/index.html")!))
        Task { @MainActor in
            registry.webView = webView
            registry.applySafeAreaInsetsToWebView()
        }
        return webView
    }

    func updateNSView(_ nsView: WKWebView, context: Context) {}

    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        let schemeHandler = SolirMacOSSchemeHandler()
        let sidecar: SolirdSidecarManager
        let registry: SolirNativeComponentRegistry
        let blobCache = SolirMacOSBlobCache()
        weak var webView: WKWebView?

        init(sidecar: SolirdSidecarManager, registry: SolirNativeComponentRegistry) {
            self.sidecar = sidecar
            self.registry = registry
        }

        func attachWebView(_ wv: WKWebView) {
            self.webView = wv
            _ = sidecar.link.connect(socketPath: sidecar.socketPath, bootSecret: sidecar.bootSecret) { [weak self] frameData in
                let b64 = frameData.base64EncodedString()
                self?.emitToJS(["channel": "link", "frameBase64": b64])
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            Task { @MainActor in
                self.registry.applySafeAreaInsetsToWebView()
            }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            guard message.name == "solirBridge",
                  let envelope = SolirBridgeEnvelope.parse(message.body) else {
                return
            }
            switch envelope {
            case .link(let data):
                sidecar.link.sendFrame(data)
            case .component(let componentMessage):
                Task { @MainActor in
                    self.registry.handleComponentMessage(componentMessage)
                }
            case .native(let cbId, let command):
                handleNativeCommand(cbId: cbId, command: command)
            case .nativeError(let cbId, let errorMessage):
                emitToJS(["channel": "native", "id": cbId, "error": errorMessage])
            }
        }

        private func handleNativeCommand(cbId: String, command: SolirNativeCommand) {
            switch command {
            case .cacheGet(let handle):
                let b64 = blobCache.get(handle)?.base64EncodedString()
                resolveNative(cbId: cbId, result: ["bytesBase64": b64 as Any])
            case .cachePut(let handle, let data):
                blobCache.put(handle, data: data)
                resolveNative(cbId: cbId, result: ["ok": true])
            case .cacheEvict(let handle):
                blobCache.evict(handle)
                resolveNative(cbId: cbId, result: ["ok": true])
            case .storageGetString(let key):
                let val = UserDefaults.standard.string(forKey: "solir.kv.\(key)")
                resolveNative(cbId: cbId, result: ["value": val as Any])
            case .storageSetString(let key, let value):
                UserDefaults.standard.set(value, forKey: "solir.kv.\(key)")
                resolveNative(cbId: cbId, result: ["ok": true])
            case .storageRemove(let key):
                UserDefaults.standard.removeObject(forKey: "solir.kv.\(key)")
                resolveNative(cbId: cbId, result: ["ok": true])
            case .filePickDirectory:
                handlePickDirectory(cbId: cbId)
            case .fileOpenInHost(let path, let app):
                Task { @MainActor in
                    let fileURL = URL(fileURLWithPath: path.rawValue)
                    if let app, app != .finder, let appURL = app.resolveApplicationURL() {
                        NSWorkspace.shared.open(
                            [fileURL],
                            withApplicationAt: appURL,
                            configuration: NSWorkspace.OpenConfiguration()
                        )
                    } else {
                        NSWorkspace.shared.open(fileURL)
                    }
                }
                resolveNative(cbId: cbId, result: ["ok": true])
            case .computerUseStatus:
                resolveNative(cbId: cbId, result: sidecar.computerUse.status().asDictionary())
            case .computerUseSetEnabled(let enabled):
                handleComputerUseSetEnabled(cbId: cbId, enabled: enabled)
            case .computerUseRequestPermissions:
                handleComputerUseRequestPermissions(cbId: cbId)
            case .secureStorageHasKey(let key):
                resolveNative(cbId: cbId, result: ["exists": sidecar.vault.hasKey(key)])
            case .secureStorageSetSecret(let key, let value):
                let ok = sidecar.vault.setSecret(key, value: value)
                if !ok {
                    rejectNative(cbId: cbId, message: "Failed to save secret to macOS Keychain")
                    return
                }
                sidecar.syncSecrets(set: [key: value], delete: [])
                resolveNative(cbId: cbId, result: ["ok": true])
            case .secureStorageDeleteSecret(let key):
                let ok = sidecar.vault.deleteSecret(key)
                if !ok {
                    rejectNative(cbId: cbId, message: "Failed to delete secret from macOS Keychain")
                    return
                }
                sidecar.syncSecrets(set: [:], delete: [key])
                resolveNative(cbId: cbId, result: ["ok": true])
            case .hostUISetColorScheme(let pref):
                Task { @MainActor in
                    self.registry.applyNativeAppearance(for: pref)
                }
                resolveNative(cbId: cbId, result: ["ok": true])
            case .hostUICopyToClipboard(let text):
                Task { @MainActor in
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(text, forType: .string)
                }
                resolveNative(cbId: cbId, result: ["ok": true])
            case .hostUINotify:
                resolveNative(cbId: cbId, result: ["ok": true])
            case .linkSend(let data):
                sidecar.link.sendFrame(data)
                resolveNative(cbId: cbId, result: ["ok": true])
            case .linkOnFrame:
                resolveNative(cbId: cbId, result: ["ok": true])
            case .trustPublicKey:
                resolveNative(cbId: cbId, result: ["publicKeyHex": sidecar.trust.publicKeyHex])
            case .trustAuthorize(let prompt):
                handleTrustAuthorize(cbId: cbId, prompt: prompt)
            }
        }

        private func handlePickDirectory(cbId: String) {
            Task { @MainActor [weak self] in
                let panel = NSOpenPanel()
                panel.canChooseDirectories = true
                panel.canChooseFiles = false
                panel.allowsMultipleSelection = false
                let picked: String? = panel.runModal() == .OK ? panel.url?.path : nil
                self?.resolveNative(cbId: cbId, result: ["path": picked as Any])
            }
        }

        private func handleComputerUseSetEnabled(cbId: String, enabled: Bool) {
            let sidecarRef = sidecar
            Task.detached(priority: .userInitiated) { [weak self] in
                let status = sidecarRef.computerUse.setEnabled(enabled) { active, sock, bin, bundleId in
                    sidecarRef.syncComputerUse(
                        active: active,
                        socketPath: sock,
                        binaryPath: bin,
                        hostBundleId: bundleId
                    )
                }
                await MainActor.run { [weak self] in
                    self?.resolveNative(cbId: cbId, result: status.asDictionary())
                }
            }
        }

        private func handleComputerUseRequestPermissions(cbId: String) {
            let sidecarRef = sidecar
            Task { @MainActor [weak self] in
                let res = sidecarRef.computerUse.requestPermissions()
                if res.wasRunning {
                    Task.detached(priority: .userInitiated) { [weak self] in
                        let status = sidecarRef.computerUse.restartIfRunning { active, sock, bin, bundleId in
                            sidecarRef.syncComputerUse(
                                active: active,
                                socketPath: sock,
                                binaryPath: bin,
                                hostBundleId: bundleId
                            )
                        }
                        await MainActor.run { [weak self] in
                            self?.resolveNative(cbId: cbId, result: status.asDictionary())
                        }
                    }
                    return
                }
                self?.resolveNative(cbId: cbId, result: sidecarRef.computerUse.status().asDictionary())
            }
        }

        private func handleTrustAuthorize(cbId: String, prompt: SolirApprovalPromptPayload) {
            let trust = sidecar.trust
            Task { @MainActor [weak self] in
                let ok = await trust.authorizeBiometricIfNeeded(
                    riskLevel: prompt.riskLevel.rawValue,
                    reason: prompt.targetResource
                )
                let scope = ok ? "once" : "deny"
                let sig = trust.signApproval(
                    challengeHash: prompt.challengeHash,
                    nonce: prompt.nonce,
                    grantScope: scope
                )
                self?.resolveNative(cbId: cbId, result: [
                    "grantScope": scope,
                    "publicKeyHex": trust.publicKeyHex,
                    "signatureHex": sig,
                    "actor": prompt.riskLevel == .critical ? "macOS TouchID" : "macOS Host",
                ])
            }
        }

        private func resolveNative(cbId: String, result: [String: Any]) {
            emitToJS(["channel": "native", "id": cbId, "result": result])
        }

        private func rejectNative(cbId: String, message: String) {
            emitToJS(["channel": "native", "id": cbId, "error": message])
        }

        private func emitToJS(_ packet: [String: Any]) {
            guard let json = try? JSONSerialization.data(withJSONObject: packet),
                  let str = String(data: json, encoding: .utf8) else {
                return
            }
            let script = "window.solirBridgeReceive && window.solirBridgeReceive(\(str));"
            DispatchQueue.main.async { [weak self] in
                self?.webView?.evaluateJavaScript(script, completionHandler: nil)
            }
        }
    }
}

enum SolirHostClipboardBridge {
    static func readPastedFiles() -> [URL] {
        let pb = NSPasteboard.general
        guard let rawUrls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] else {
            return []
        }
        return rawUrls.filter { url in
            var isDir: ObjCBool = false
            return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir) && !isDir.boolValue
        }
    }

    static func readPastedImage() -> (String, Data)? {
        let pb = NSPasteboard.general
        let plainText = pb.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let allowsImageData = plainText.isEmpty || (!plainText.contains(" ") && !plainText.contains("\n"))
        guard allowsImageData else { return nil }
        let stamp = Int(Date().timeIntervalSince1970 * 1000)
        if let png = pb.data(forType: .png), !png.isEmpty {
            return ("pasted-image-\(stamp).png", png)
        }
        if let jpeg = pb.data(forType: NSPasteboard.PasteboardType("public.jpeg")), !jpeg.isEmpty {
            return ("pasted-image-\(stamp).jpg", jpeg)
        }
        if let tiff = pb.data(forType: .tiff) ?? NSImage(pasteboard: pb)?.tiffRepresentation,
           let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            return ("pasted-image-\(stamp).png", png)
        }
        return nil
    }
}
