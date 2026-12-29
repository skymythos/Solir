import AppKit
import Foundation
import WebKit

private final class ForwardedProbe: NSObject {
    @objc func didReceiveNavigation() {}
}

@main
struct BrowserStorageChecks {
    static func main() throws {
        checkDelegateForwarding()
        checkSafariUserAgentConfiguration()
        try checkDownloadPolicy()
        var rules = BrowserRules()
        precondition(rules.askLocation)
        precondition(!rules.set(origin: "https://name@example.org", key: "download", value: "allow"))
        precondition(!rules.set(origin: "https://example.org/a", key: "browse", value: "block"))
        precondition(rules.set(origin: "https://EXAMPLE.org:443", key: "download", value: "block"))
        let page = URL(string: "https://example.org/file.zip")
        precondition(rules.decision("download", at: page) == "block")
        precondition(rules.decision("download", at: URL(string:"https://example.org:8443/a")) == "allow")
        precondition(rules.set(origin: "https://example.org", key: "download", value: "inherit") && rules.sites.isEmpty)
        precondition(rules.set(origin: "", key:"browse", value:"block"))
        precondition(rules.decision("camera", at: page) == "block")
        precondition(DownloadRecord.filename("../../a.txt") == "a.txt")
        precondition(DownloadRecord.filename(".hidden") == "download")
        precondition(DownloadRecord.mustPrompt("installer.DMG"))
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let url = root.appendingPathComponent("report.pdf")
        try Data([1]).write(to: url)
        let stage = try BrowserDestination(chosen: url)
        try Data([2]).write(to: stage.partial)
        let next = try stage.publish()
        precondition(next.lastPathComponent == "report (1).pdf")
        let untouched = try Data(contentsOf: url)
        let received = try Data(contentsOf: next)
        precondition(untouched == Data([1]) && received == Data([2]))
        precondition(stage.discard() && stage.discard())
        let other = try BrowserDestination(chosen: url)
        try Data([3]).write(to: other.partial)
        precondition(other.discard())
        let link = try BrowserDestination(chosen: url)
        try FileManager.default.createSymbolicLink(at: link.partial, withDestinationURL: url)
        do {
            _ = try link.publish()
            preconditionFailure("Published a symbolic link")
        } catch CocoaError.fileReadUnknown {
            precondition(link.discard())
        }
        let names = try FileManager.default.contentsOfDirectory(atPath: root.path)
        precondition(names.sorted() == ["report (1).pdf","report.pdf"])
        print("Browser policy and download storage checks passed")
    }
    @MainActor
    static func checkDelegateForwarding() {
        let probe = ForwardedProbe()
        let selector = #selector(ForwardedProbe.didReceiveNavigation)
        let proxy = BrowserDelegateForwarder(forwarding: probe)
        precondition(proxy.responds(to: selector))
        precondition(proxy.forwardingTarget(for: selector) as? ForwardedProbe === probe)
        proxy.stopForwarding()
        precondition(!proxy.responds(to: selector) && proxy.forwardingTarget(for: selector) == nil)
    }

    @MainActor
    static func checkSafariUserAgentConfiguration() {
        let fallback = OperatingSystemVersion(majorVersion: 26, minorVersion: 4, patchVersion: 1)
        precondition(
            BrowserProfile.safariApplicationName(bundleVersion: "27.3", osVersion: fallback)
                == "Version/27.3 Safari/605.1.15"
        )
        precondition(
            BrowserProfile.safariApplicationName(bundleVersion: "18.4.1", osVersion: fallback)
                == "Version/18.4.1 Safari/605.1.15"
        )
        for invalid in [nil, "", "27", "27..3", "27.3-beta", "27.3\r\nInjected: 1", "12345.1"] {
            precondition(
                BrowserProfile.safariApplicationName(bundleVersion: invalid, osVersion: fallback)
                    == "Version/26.4 Safari/605.1.15"
            )
        }
        _ = NSApplication.shared
        precondition(BrowserProfile.current == nil)
        let previewConfig = BrowserProfile.webConfiguration(UUID(), preview: true)
        precondition(BrowserProfile.current == nil)
        precondition(!previewConfig.websiteDataStore.isPersistent)
        precondition(previewConfig.webExtensionController == nil)
        guard let appName = previewConfig.applicationNameForUserAgent else {
            preconditionFailure("Missing Safari applicationNameForUserAgent on configuration")
        }
        precondition(appName.hasPrefix("Version/") && appName.hasSuffix(" Safari/605.1.15"))

        let ua = evaluateUserAgent(configuration: previewConfig)
        precondition(ua.hasPrefix("Mozilla/5.0 (Macintosh;"))
        precondition(ua.contains("AppleWebKit/605.1.15 (KHTML, like Gecko) Version/"))
        precondition(ua.hasSuffix(" Safari/605.1.15"))
    }

    @MainActor
    private static func evaluateUserAgent(configuration: WKWebViewConfiguration) -> String {
        let web = WKWebView(frame: .zero, configuration: configuration)
        var resolved: String?
        web.evaluateJavaScript("navigator.userAgent") { value, _ in
            resolved = value as? String ?? ""
        }
        let deadline = Date().addingTimeInterval(5)
        while resolved == nil && Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02))
        }
        guard let ua = resolved, !ua.isEmpty else {
            preconditionFailure("Timed out reading WKWebView navigator.userAgent")
        }
        return ua
    }

    static func checkDownloadPolicy() throws {
        let source = URL(string: "https://example.org/index")!
        let same = URL(string: "https://example.org:443/file")!
        let other = URL(string: "https://example.org:8443/file")!
        let localBlob = URL(string: "blob:https://example.org/test")!
        let otherBlob = URL(string: "blob:https://other.example.org/test")!
        var rules = BrowserRules()
        func result(_ url: URL, _ name: String = "readme.txt") -> DownloadDisposition {
            rules.downloadDisposition(from: source, to: url, name: name)
        }
        precondition(result(same) == .ask)
        rules.askLocation = false
        precondition(result(same) == .automatic && result(other) == .ask)
        precondition(result(localBlob) == .ask && result(otherBlob) == .deny)
        precondition(result(same, "unsafe.COMMAND") == .ask)
        precondition(result(URL(fileURLWithPath: "/file")) == .deny)
        precondition(rules.set(origin: "https://example.org:8443", key: "download", value: "block"))
        precondition(result(other) == .deny && result(same) == .automatic)
        precondition(rules.set(origin: "https://example.org", key: "download", value: "ask"))
        precondition(result(same) == .ask)
        precondition(rules.set(origin: "https://example.org", key: "download", value: "block"))
        precondition(result(same) == .deny && result(localBlob) == .deny)
        let persisted = try JSONEncoder().encode(rules)
        let restored = try JSONDecoder().decode(BrowserRules.self, from: persisted)
        precondition(!restored.askLocation && restored.sites == rules.sites)
    }
}
