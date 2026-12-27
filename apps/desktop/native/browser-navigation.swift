import WebKit

class BrowserDelegateForwarder: NSObject {
    private(set) var forwardedDelegate: NSObjectProtocol?

    init(forwarding delegate: NSObjectProtocol?) {
        forwardedDelegate = delegate
        super.init()
    }

    @MainActor
    func stopForwarding() {
        forwardedDelegate = nil
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || forwardedDelegate?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        if forwardedDelegate?.responds(to: selector) == true { return forwardedDelegate }
        return super.forwardingTarget(for: selector)
    }
}

final class BrowserNavigationObserver: BrowserDelegateForwarder, WKNavigationDelegate {
    private var downstream: WKNavigationDelegate? { forwardedDelegate as? WKNavigationDelegate }
    private let report: @MainActor ([String: Any]) -> Void
    private var latest: WKNavigation?
    private var completed = false
    private weak var access: BrowserAccess?
    private let check: BrowserCheck
    private var approvedSite: String?
    private var claim: (WKNavigation, UInt64)?

    @MainActor
    init(view: WKWebView, access: BrowserAccess?, check: @escaping BrowserCheck, report: @escaping @MainActor ([String: Any]) -> Void) {
        self.report = report
        self.access = access
        self.check = check
        super.init(forwarding: view.navigationDelegate)
        view.navigationDelegate = self
    }

    @MainActor
    func stop(on view: WKWebView) {
        if view.navigationDelegate === self { view.navigationDelegate = downstream }
        latest = nil
        invalidate()
        access = nil
    }

    @MainActor
    func invalidate() {
        claim = nil
        approvedSite = nil
    }

    @MainActor
    func load(_ view: WKWebView, claim raw: String) {
        invalidate()
        let fields = raw.split(separator: ":", maxSplits: 1)
        guard fields.count == 2, let token = UInt64(fields[0]), let url = URL(string: String(fields[1])),
              url.absoluteString == "about:blank" || check(url, true),
              let navigation = view.load(URLRequest(url: url)) else { return }
        claim = (navigation, token)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let downstream, downstream.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationAction:decisionHandler:")) else { return decisionHandler(.cancel) }
        downstream.webView?(webView, decidePolicyFor: action) { [weak self] policy in
            guard let self else { return decisionHandler(.cancel) }
            guard policy == .allow, action.targetFrame?.isMainFrame == true else { return decisionHandler(policy) }
            self.approvedSite = nil
            self.admit(action.request.url, response: false) { allowed in
                if allowed { return decisionHandler(.allow) }
                decisionHandler(.cancel)
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard let downstream, downstream.responds(to: NSSelectorFromString("webView:decidePolicyForNavigationResponse:decisionHandler:")) else { return decisionHandler(.cancel) }
        downstream.webView?(webView, decidePolicyFor: response) { [weak self] policy in
            guard let self else { return decisionHandler(.cancel) }
            guard policy == .allow, response.isForMainFrame else { return decisionHandler(policy) }
            self.admit(response.response.url, response: true) { allowed in
                if allowed { return decisionHandler(.allow) }
                decisionHandler(.cancel)
            }
        }
    }

    @MainActor
    private func admit(_ target: URL?, response: Bool, complete: @escaping (Bool) -> Void) {
        guard let url = target else { return complete(false) }
        if url.absoluteString == "about:blank" { return complete(true) }
        guard check(url, true), let site = BrowserRules.origin(url) else { return complete(false) }
        guard let access else { return complete(true) }
        if response, approvedSite == site, access.profile.rules.decision("browse", at: url) != "block" {
            return complete(true)
        }
        access.authorize("browse", at: url, title: \.browse) { [weak self] allowed in
            guard let self, allowed, self.check(url, true) else {
                access.report(["type":"blocked", "url":url.absoluteString, "reason":"Browsing blocked by site permissions"])
                return complete(false)
            }
            self.approvedSite = site
            complete(true)
        }
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        approvedSite = nil
        if let (expected, token) = claim, navigation === expected {
            claim = nil
            report(["type":"userDocument", "token":token])
        }
        downstream?.webView?(webView, didCommit: navigation)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        receive(download)
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        receive(download)
    }

    @MainActor
    private func receive(_ download: WKDownload) {
        guard let access else { return download.cancel(nil) }
        access.start(download)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        access?.resetDocument()
        latest = navigation
        completed = false
        report(["type": "loadStarted"])
        downstream?.webView?(webView, didStartProvisionalNavigation: navigation)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if latest === navigation { completed = true; approvedSite = nil }
        downstream?.webView?(webView, didFinish: navigation)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        downstream?.webView?(webView, didFailProvisionalNavigation: navigation, withError: error)
        failure(webView, navigation: navigation, error: error as NSError)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        downstream?.webView?(webView, didFail: navigation, withError: error)
        failure(webView, navigation: navigation, error: error as NSError)
    }

    @MainActor
    private func failure(_ view: WKWebView, navigation: WKNavigation?, error: NSError) {
        if claim?.0 === navigation { claim = nil }
        guard !completed, latest == nil || latest === navigation,
              let reason = Self.reason(error),
              let url = (error.userInfo[NSURLErrorFailingURLErrorKey] as? URL) ?? view.url,
              let scheme = url.scheme?.lowercased(), ["http","https"].contains(scheme),
              url.host != nil, url.user == nil, url.password == nil else { return }
        completed = true
        report(["type":"loadFailed","reason":reason,"url":url.absoluteString])
    }

    static func reason(_ error: NSError) -> String? {
        guard error.domain == NSURLErrorDomain else { return nil }
        switch error.code {
        case NSURLErrorCancelled: return nil
        case NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed: return "dns"
        case NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost: return "offline"
        case NSURLErrorCannotConnectToHost: return "refused"
        case NSURLErrorTimedOut: return "timeout"
        case NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateUntrusted,
             NSURLErrorServerCertificateHasBadDate, NSURLErrorServerCertificateNotYetValid,
             NSURLErrorServerCertificateHasUnknownRoot: return "certificate"
        default: return "other"
        }
    }
}
