import AppKit
import WebKit

struct BrowserPrompts: Decodable {
    @MainActor static var current: BrowserPrompts?
    let cancel: String
    let allowOnce: String
    let browse: String
    let tools: String
    let debug: String
    let enablePrompt: String
    let publisher: String
    let pageAccess: String
    let enableExtension: String
}

@MainActor
@_cdecl("solir_browser_prompts")
func browserPrompts(_ raw: UnsafePointer<CChar>) {
    BrowserPrompts.current = try? JSONDecoder().decode(BrowserPrompts.self, from: Data(String(cString: raw).utf8))
}

typealias BrowserPermission = @convention(c) (UnsafeMutableRawPointer, UnsafePointer<CChar>?, Bool) -> Bool
typealias BrowserCheck = @MainActor (URL?, Bool) -> Bool

@MainActor
final class BrowserAccess: NSObject, WKUIDelegate, WKWebExtensionTab {
    weak var view: WKWebView?
    private var downstream: WKUIDelegate?
    private var live = true
    private var prompt: NSWindow?
    private var document = UUID()
    private var decision: ((Bool) -> Void)?
    private let check: BrowserCheck
    let profile: BrowserProfile
    let report: ([String: Any]) -> Void
    var onStopPicking: (() -> Void)?
    private var approvedTools: UUID?

    init(_ view: WKWebView, profile: BrowserProfile, check: @escaping BrowserCheck, report: @escaping ([String:Any]) -> Void) {
        self.view = view
        self.profile = profile
        self.downstream = view.uiDelegate
        self.check = check
        self.report = report
        super.init()
        view.uiDelegate = self
        profile.attach(self)
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || downstream?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        if downstream?.responds(to: selector) == true { return downstream }
        return super.forwardingTarget(for: selector)
    }

    func webView(for context: WKWebExtensionContext) -> WKWebView? {
        guard toolsAllowed, profile.extensions.permits(context, in: self) else { return nil }
        return view
    }

    func shouldGrantPermissionsOnUserGesture(for context: WKWebExtensionContext) -> Bool {
        toolsAllowed && profile.extensions.permits(context, in: self)
    }

    var toolsAllowed: Bool {
        guard let view, user(view.url) else { return false }
        let rule = profile.rules.decision("tools", at: view.url)
        return rule == "allow" || (rule == "ask" && approvedTools == document)
    }

    func user(_ url: URL? = nil) -> Bool { live && view != nil && check(url, false) }

    private func canPrompt(_ key: String) -> Bool {
        live && view != nil && check(nil, key == "browse")
    }

    var windowReady: NSWindow? {
        guard user(), let window = view?.window, window.attachedSheet == nil else { return nil }
        return window
    }

    func fail(_ code: String) { report(["type":"browserProblem","problem":code]) }

    func stop() {
        live = false
        resetDocument()
        profile.detach(self)
        if view?.uiDelegate === self { view?.uiDelegate = downstream }
        downstream = nil
        view = nil
    }

    func resetDocument() {
        document = UUID()
        approvedTools = nil
        profile.extensions.revoke(self)
        if let prompt { prompt.sheetParent?.endSheet(prompt, returnCode: .cancel) }
        prompt = nil
        let previous = decision
        decision = nil
        previous?(false)
        report(["type":"debugOff"])
    }

    func restrict() {
        resetDocument()
        profile.downloads.stop(self)
        applyRules()
    }

    func applyRules() {
        guard let view else { return }
        let rules = profile.rules
        if !user() || rules.decision("camera", at: view.url) == "block" {
            view.setCameraCaptureState(.none, completionHandler: nil)
        }
        if !user() || rules.decision("microphone", at: view.url) == "block" {
            view.setMicrophoneCaptureState(.none, completionHandler: nil)
        }
        if !user() || rules.decision("debug", at: view.url) != "allow" { report(["type":"debugOff"]) }
        if !user() || rules.decision("tools", at: view.url) != "allow" {
            approvedTools = nil
            profile.extensions.revoke(self)
            onStopPicking?()
        }
    }

    func authorize(_ key: String, at url: URL?, title: KeyPath<BrowserPrompts, String>, completion: @escaping (Bool) -> Void) {
        let permission = profile.rules.decision(key, at: url)
        guard permission == "ask" else { return completion(permission == "allow") }
        guard let site = BrowserRules.origin(url), canPrompt(key), let window = view?.window,
              window.attachedSheet == nil, decision == nil, let text = BrowserPrompts.current else { return completion(false) }
        let pageID = document
        let alert = NSAlert()
        alert.messageText = text[keyPath: title]
        alert.informativeText = site
        alert.addButton(withTitle: text.cancel)
        alert.addButton(withTitle: text.allowOnce)
        prompt = alert.window
        decision = completion
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self, pageID == self.document else { return }
            let next = self.decision
            self.decision = nil
            self.prompt = nil
            next?(response == .alertSecondButtonReturn && self.canPrompt(key) && self.profile.rules.decision(key, at: url) != "block")
        }
    }

    func requestTools(_ run: @escaping (Bool) -> Void) {
        guard let view, user(view.url) else { return run(false) }
        if toolsAllowed { return run(true) }
        authorize("tools", at: view.url, title: \.tools) { [weak self] granted in
            guard let self, granted, self.user(self.view?.url) else { return run(false) }
            self.approvedTools = self.document
            run(self.toolsAllowed)
        }
    }

    func requestDebugger() {
        guard user() else { return }
        authorize("debug", at: view?.url, title: \.debug) { [weak self] granted in
            guard let self, self.user() else { return }
            if granted { self.report(["type":"debugOn"]); return }
            self.fail("denied")
        }
    }

    func start(_ download: WKDownload) {
        guard user() else { return download.cancel(nil) }
        profile.downloads.start(download, from: self)
    }

    func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        guard web === view, !web.isHiddenOrHasHiddenAncestor, frame.isMainFrame, user(web.url),
              let site = BrowserRules.origin(web.url), originMatches(origin, site: site),
              BrowserRules.origin(frame.request.url) == site else { return decisionHandler(.deny) }
        let rules = profile.rules
        var requested: [String]
        switch type {
        case .camera: requested = ["camera"]
        case .microphone: requested = ["microphone"]
        case .cameraAndMicrophone: requested = ["camera", "microphone"]
        @unknown default: return decisionHandler(.deny)
        }
        let permissions = requested.map { rules.decision($0, at: web.url) }
        if permissions.contains("block") { return decisionHandler(.deny) }
        if permissions.contains("ask") { return decisionHandler(.prompt) }
        decisionHandler(.grant)
    }

    func webView(_ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard web === view, frame.isMainFrame, !web.isHiddenOrHasHiddenAncestor, user(web.url),
              let site = BrowserRules.origin(web.url), BrowserRules.origin(frame.request.url) == site,
              profile.rules.decision("upload", at: web.url) != "block", let window = windowReady else { return completionHandler(nil) }
        let picker = NSOpenPanel()
        let pageID = document
        picker.message = site
        picker.allowsMultipleSelection = parameters.allowsMultipleSelection
        picker.canChooseDirectories = parameters.allowsDirectories
        prompt = picker
        picker.beginSheetModal(for: window) { [weak self] response in
            guard let self, self.document == pageID else { return completionHandler(nil) }
            self.prompt = nil
            guard response == .OK, self.user(), BrowserRules.origin(web.url) == site,
                  self.profile.rules.decision("upload", at: web.url) != "block" else { return completionHandler(nil) }
            completionHandler(picker.urls)
        }
    }

    private func originMatches(_ origin: WKSecurityOrigin, site: String) -> Bool {
        var components = URLComponents()
        components.scheme = origin.protocol
        components.host = origin.host
        if origin.port > 0 { components.port = origin.port }
        return BrowserRules.origin(components.url) == site
    }
}
