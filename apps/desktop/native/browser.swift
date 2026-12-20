import AppKit
import WebKit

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

    init(view: WKWebView, context: UnsafeMutableRawPointer, callback: @escaping BrowserCallback) {
        self.view = view
        self.context = context
        self.callback = callback
        super.init()
        view.configuration.userContentController.add(self, contentWorld: world, name: "solirPick")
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
                    self?.send(["type": "title", "title": String((web.title ?? "").prefix(512))])
                }
            }
        ]
        navigation()
    }

    deinit {
        callback(context, nil)
    }

    func navigation() {
        guard let web = view, let url = web.url?.absoluteString else { return }
        send(["type": "navigation", "url": url, "canGoBack": web.canGoBack,
              "canGoForward": web.canGoForward, "isLoading": web.isLoading])
    }

    func installPicker() {
        guard !picker.isEmpty else { return }
        view?.evaluateJavaScript(picker, in: nil, in: world, completionHandler: nil)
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
        guard message.frameInfo.isMainFrame, !picker.isEmpty, let view,
              let url = view.url?.absoluteString, var event = message.body as? [String: Any] else { return }
        if event["type"] as? String == "exitPicker" {
            send(["type": "exitPicker"])
            return
        }
        guard let rect = event["rect"] as? [String: CGFloat],
              let x = rect["x"], let y = rect["y"], let w = rect["width"], let h = rect["height"]
        else { return }
        event["type"] = "annotationPicked"
        event["url"] = url
        let region = CGRect(x: x, y: y, width: w, height: h)
        capture(view.bounds.intersection(region), width: 960) { [weak self] image in
            guard let self, !self.picker.isEmpty, self.view?.url?.absoluteString == url else { return }
            event["thumbnailDataUrl"] = image
            self.send(event)
        }
    }
}

private var observerKey: UInt8 = 0

@MainActor
@_cdecl("solir_browser_observe")
func browserObserve(_ ptr: UnsafeMutableRawPointer, _ context: UnsafeMutableRawPointer, _ callback: @escaping BrowserCallback) {
    let web = Unmanaged<WKWebView>.fromOpaque(ptr).takeUnretainedValue()
    let observer = BrowserObserver(view: web, context: context, callback: callback)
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
    case "stopPicking":
        observer.picker = ""
        web.evaluateJavaScript("window.solirStopPicking?.()", in: nil, in: observer.world, completionHandler: nil)
    case "clearSnapshot":
        observer.snapshotGeneration += 1
        observer.send(["type": "snapshot", "dataUrl": NSNull()])
    case "close":
        web.configuration.userContentController.removeScriptMessageHandler(forName: "solirPick", contentWorld: observer.world)
        objc_setAssociatedObject(web, &observerKey, nil, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    default:
        observer.picker = command
        observer.installPicker()
    }
}
