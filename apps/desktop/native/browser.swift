import AppKit
import WebKit

private let browserTitleLimit = 512

typealias BrowserCallback = @convention(c) (UnsafeMutableRawPointer, UnsafePointer<CChar>?) -> Void

@MainActor
private final class BrowserObserver: NSObject, WKScriptMessageHandler {
    let context: UnsafeMutableRawPointer
    let callback: BrowserCallback
    weak var view: WKWebView?
    var observations: [NSKeyValueObservation] = []
    let world = WKContentWorld.world(name: "ai.solir.browser")
    var picker = ""
    var snapshotGeneration = 0
    var findGeneration = 0
    var hideMarkers = false
    var peeking = false
    var covered = false
    var selectionGeneration = 0
    var monitor: Any?
    var navigationObserver: BrowserNavigationObserver?
    var access: BrowserAccess?

    init(view: WKWebView, context: UnsafeMutableRawPointer, callback: @escaping BrowserCallback, _ userProfile: Bool, _ permitted: @escaping BrowserPermission) {
        self.view = view
        self.context = context
        self.callback = callback
        super.init()
        let check: BrowserCheck = { [weak self] url, navigation in
            guard let self else { return false }
            guard let url else { return permitted(self.context, nil, navigation) }
            return url.absoluteString.withCString { permitted(self.context, $0, navigation) }
        }
        if userProfile, let profile = BrowserProfile.current {
            access = BrowserAccess(view, profile: profile, check: check, report: { [weak self] event in self?.send(event) })
            access?.onStopPicking = { [weak self] in self?.endPicking() }
        }
        navigationObserver = BrowserNavigationObserver(view: view, access: access, check: check) { [weak self] event in
            self?.selectionGeneration += 1
            self?.findGeneration += 1
            self?.send(event)
            if event["type"] as? String == "userDocument" { self?.navigation() }
        }
        view.configuration.userContentController.add(self, contentWorld: world, name: "solirPick")
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            if MainActor.assumeIsolated({ self.handleKey(event) }) { return nil }
            return event
        }
        observations = [
            view.observe(\.url) { [weak self] _, _ in MainActor.assumeIsolated { self?.navigation() } },
            view.observe(\.isLoading) { [weak self] web, _ in
                MainActor.assumeIsolated {
                    self?.navigation()
                    if !web.isLoading { self?.installPicker() }
                }
            },
            view.observe(\.canGoBack) { [weak self] _, _ in MainActor.assumeIsolated { self?.navigation() } },
            view.observe(\.canGoForward) { [weak self] _, _ in MainActor.assumeIsolated { self?.navigation() } },
            view.observe(\.title) { [weak self] web, _ in
                MainActor.assumeIsolated {
                    self?.send(["type": "title", "url": web.url?.absoluteString ?? "",
                                "title": String((web.title ?? "").prefix(browserTitleLimit))])
                }
            }
        ]
        navigation()
    }

    deinit {
        callback(context, nil)
    }

    func handleKey(_ event: NSEvent) -> Bool {
        guard let web = view, let window = web.window, event.window === window,
              let responder = window.firstResponder as? NSView,
              responder === web || responder.isDescendant(of: web), !web.isHiddenOrHasHiddenAncestor
        else { return false }
        if event.keyCode == 53 && web.isLoading {
            web.stopLoading()
            return true
        }
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        guard modifiers.contains(.command), modifiers.isDisjoint(with: [.control, .option]),
              var key = event.charactersIgnoringModifiers?.lowercased()
        else { return false }
        let shift = modifiers.contains(.shift)
        if shift && key == ">" { key = "." }
        guard ["j", "l", "d", "f", "g", "p", "=", "+", "-", "0", "[", "]", "r", "."].contains(key) else { return false }
        if shift && !["g", "r", "+", "=", "."].contains(key) { return false }
        if key == "." && !shift { return false }
        send(["type": "shortcut", "key": key, "shift": shift])
        return true
    }

    func find(_ query: String, request: [String: Any]) {
        guard let web = view else { return }
        findGeneration += 1
        let generation = findGeneration
        let config = WKFindConfiguration()
        config.backwards = request["backwards"] as? Bool ?? false
        config.caseSensitive = request["sensitive"] as? Bool ?? false
        config.wraps = true
        web.find(query, configuration: config) { [weak self] result in
            guard let self, generation == self.findGeneration,
                  let id = request["requestId"] as? String else { return }
            let event: [String: Any] = ["type": "findResult", "requestId": id, "matched": result.matchFound]
            guard result.matchFound else { return self.send(event) }
            web.solirFindOrdinal(query, sensitive: config.caseSensitive, world: self.world) { [weak self] counts in
                guard let self, generation == self.findGeneration else { return }
                self.send(event.merging(counts) { original, _ in original })
            }
        }
    }

    func copyScreenshot() {
        guard let web = view else { return }
        let url = web.url
        web.takeSnapshot(with: nil) { [weak self] image, _ in
            guard let self, let web = self.view, web.url == url else { return }
            var success = false
            if let image {
                let board = NSPasteboard.general
                board.prepareForNewContents(with: .currentHostOnly)
                success = board.writeObjects([image])
            }
            self.send(["type": "screenshot", "success": success])
        }
    }

    func refreshMarkers() {
        let mode = hideMarkers || peeking
        let script = "window.solirMarkerVisibility?.(\(mode),\(peeking))"
        view?.evaluateJavaScript(script, in: nil, in: world, completionHandler: nil)
    }

    func openDocument(_ web: WKWebView, command: String, expected: String?) -> Bool {
        guard let window = web.window, !web.isLoading,
              let url = web.url, url.absoluteString == expected,
              url.scheme == "http" || url.scheme == "https",
              url.host != nil, url.user == nil, url.password == nil else { return false }
        if command == "openExternal" { return NSWorkspace.shared.open(url) }
        guard command == "print" else { return false }
        let operation = web.printOperation(with: NSPrintInfo.shared)
        operation.canSpawnSeparateThread = true
        operation.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
        return true
    }

    func act(_ raw: String) {
        guard let web = view, let data = raw.data(using: .utf8),
              let request = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let command = request["action"] as? String else { return }
        switch command {
        case "print", "openExternal":
            if !openDocument(web, command: command, expected: request["url"] as? String) {
                send(["type": "documentFailed"])
            }
        case "stopLoading": web.stopLoading()
        case "reloadFromOrigin": web.reloadFromOrigin()
        case "find":
            guard let query = request["query"] as? String else { return }
            find(query, request: request)
        case "clearFind": find("", request: [:])
        case "copyScreenshot": copyScreenshot()
        case "clearCache":
            let kinds = Set([WKWebsiteDataTypeDiskCache, WKWebsiteDataTypeMemoryCache])
            web.configuration.websiteDataStore.removeData(ofTypes: kinds, modifiedSince: .distantPast) { [weak self] in
                self?.send(["type": "cacheCleared"])
            }
        case "pauseMedia", "resumeMedia":
            if #available(macOS 12.0, *) { web.setAllMediaPlaybackSuspended(command == "pauseMedia", completionHandler: nil) }
        case "hideMarkers", "showMarkers":
            hideMarkers = command == "hideMarkers"
            refreshMarkers()
        case "peekOriginal", "endPeek":
            peeking = command == "peekOriginal"
            refreshMarkers()
        default: break
        }
    }

    func endPicking(notify: Bool = true) {
        guard !picker.isEmpty else { return }
        send(["type":"pickerPaused","paused":false])
        selectionGeneration += 1
        picker = ""
        hideMarkers = false
        peeking = false
        view?.evaluateJavaScript("window.solirStopPicking?.()", in: nil, in: world, completionHandler: nil)
        if notify { send(["type":"exitPicker"]) }
    }

    func stop() {
        selectionGeneration += 1
        findGeneration += 1
        snapshotGeneration += 1
        endPicking(notify: false)
        access?.stop()
        access = nil
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        if let view { navigationObserver?.stop(on: view) }
        navigationObserver = nil
        view?.configuration.userContentController.removeScriptMessageHandler(forName: "solirPick", contentWorld: world)
        observations.removeAll()
        view = nil
    }

    func navigation() {
        guard let web = view, let url = web.url?.absoluteString else { return }
        var event: [String: Any] = ["type": "navigation", "url": url, "canGoBack": web.canGoBack,
                                    "canGoForward": web.canGoForward, "isLoading": web.isLoading]
        if !web.isLoading { event["title"] = String((web.title ?? "").prefix(browserTitleLimit)) }
        send(event)
    }

    func installPicker() {
        guard !picker.isEmpty else { return }
        if let access, !access.toolsAllowed { return endPicking() }
        selectionGeneration += 1
        let generation = selectionGeneration
        view?.evaluateJavaScript(picker, in: nil, in: world) { [weak self] _ in
            guard let self, self.selectionGeneration == generation else { return }
            self.refreshMarkers()
            if self.covered { self.snapshot() }
        }
    }

    func send(_ event: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
        String(decoding: data, as: UTF8.self).withCString { callback(context, $0) }
    }

    func capture(_ bounds: CGRect, width: CGFloat, completion: @escaping (String?) -> Void) {
        guard let view, !bounds.isEmpty else { return completion(nil) }
        let config = WKSnapshotConfiguration()
        config.rect = bounds
        config.snapshotWidth = NSNumber(value: Double(min(bounds.width, width)))
        view.takeSnapshot(with: config) { image, _ in
            guard let raw = image?.tiffRepresentation,
                  let bitmap = NSBitmapImageRep(data: raw),
                  let data = bitmap.representation(using: .jpeg, properties: [.compressionFactor: 0.8])
            else { return completion(nil) }
            completion("data:image/jpeg;base64," + data.base64EncodedString())
        }
    }

    func snapshot() {
        guard let view else { return }
        snapshotGeneration += 1
        let generation = snapshotGeneration
        capture(view.bounds, width: 1200) { [weak self] data in
            guard let self, let data, self.snapshotGeneration == generation else { return }
            self.send(["type": "snapshot", "dataUrl": data])
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, !picker.isEmpty, access?.toolsAllowed != false, let view,
              let url = view.url?.absoluteString, var event = message.body as? [String: Any] else { return }
        if event["type"] as? String == "pickerPaused", let paused = event["paused"] as? Bool {
            send(["type":"pickerPaused","paused":paused])
            return
        }
        if event["type"] as? String == "exitPicker" {
            send(["type": "exitPicker"])
            return
        }
        guard let rect = event["rect"] as? [String: CGFloat],
              let x = rect["x"], let y = rect["y"], let w = rect["width"], let h = rect["height"]
        else { return }
        event["type"] = "annotationPicked"
        event["url"] = url
        let zoom = view.pageZoom
        let region = CGRect(x: x * zoom, y: y * zoom, width: w * zoom, height: h * zoom)
        selectionGeneration += 1
        let generation = selectionGeneration
        capture(view.bounds.intersection(region), width: 960) { [weak self] image in
            guard let self, generation == self.selectionGeneration, !self.picker.isEmpty, self.view?.url?.absoluteString == url else { return }
            event["thumbnailDataUrl"] = image
            self.send(event)
        }
    }
}

private var observerKey: UInt8 = 0

@MainActor
@_cdecl("solir_browser_observe")
func browserObserve(_ ptr: UnsafeMutableRawPointer, _ context: UnsafeMutableRawPointer, _ callback: @escaping BrowserCallback, _ userProfile: Bool, _ permitted: @escaping BrowserPermission) {
    let web = Unmanaged<WKWebView>.fromOpaque(ptr).takeUnretainedValue()
    let observer = BrowserObserver(view: web, context: context, callback: callback, userProfile, permitted)
    objc_setAssociatedObject(web, &observerKey, observer, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
}

@MainActor
@_cdecl("solir_browser_action")
func browserAction(_ ptr: UnsafeMutableRawPointer, _ action: UnsafePointer<CChar>) {
    let web = Unmanaged<WKWebView>.fromOpaque(ptr).takeUnretainedValue()
    guard let observer = objc_getAssociatedObject(web, &observerKey) as? BrowserObserver else { return }
    let command = String(cString: action)
    switch command {
    case "back": web.goBack()
    case "forward": web.goForward()
    case "snapshot": observer.snapshot()
    case "cover":
        observer.covered = true
        observer.snapshot()
    case "stopPicking": observer.endPicking(notify: false)
    case "restrict":
        observer.navigationObserver?.invalidate()
        observer.access?.restrict()
    case "requestDebug": observer.access?.requestDebugger()
    case "clearSnapshot":
        observer.covered = false
        observer.snapshotGeneration += 1
        observer.send(["type": "snapshot", "dataUrl": NSNull()])
    case "close":
        observer.stop()
        objc_setAssociatedObject(web, &observerKey, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    default:
        if command.hasPrefix("userDocument:") {
            observer.navigationObserver?.load(web, claim: String(command.dropFirst("userDocument:".count)))
            return
        }
        if command.hasPrefix("page:") {
            observer.act(String(command.dropFirst(5)))
            return
        }
        if command.hasPrefix("profile:"), let access = observer.access {
            access.profile.handle(String(command.dropFirst(8)), from: access)
            return
        }
        if command.hasPrefix("picker:") {
            let install: (Bool) -> Void = { [weak observer] granted in
                guard let observer else { return }
                guard granted else {
                    observer.send(["type":"exitPicker"])
                    observer.access?.fail("denied")
                    return
                }
                observer.picker = String(command.dropFirst(7))
                observer.installPicker()
            }
            if let access = observer.access { return access.requestTools(install) }
            install(true)
        }
    }
}
