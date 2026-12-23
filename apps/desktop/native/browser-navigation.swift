import WebKit

final class BrowserNavigationObserver: NSObject, WKNavigationDelegate {
    private let downstream: WKNavigationDelegate?
    private let report: @MainActor ([String: Any]) -> Void
    private var latest: WKNavigation?
    private var completed = false

    @MainActor
    init(view: WKWebView, report: @escaping @MainActor ([String: Any]) -> Void) {
        self.downstream = view.navigationDelegate
        self.report = report
        super.init()
        view.navigationDelegate = self
    }

    override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || downstream?.responds(to: selector) == true
    }

    override func forwardingTarget(for selector: Selector!) -> Any? {
        if downstream?.responds(to: selector) == true { return downstream }
        return super.forwardingTarget(for: selector)
    }

    @MainActor
    func stop(on view: WKWebView) {
        if view.navigationDelegate === self { view.navigationDelegate = downstream }
        latest = nil
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        latest = navigation
        completed = false
        report(["type": "loadStarted"])
        downstream?.webView?(webView, didStartProvisionalNavigation: navigation)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if latest === navigation { completed = true }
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
