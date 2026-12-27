import AppKit
import ApplicationServices
import ScreenCaptureKit

private let captureBounds = CGSize(width: 1280, height: 800)
private let captureScaleLimit: CGFloat = 2

private func mediaAttribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

private func mediaTitle(_ element: AXUIElement) -> String {
    (mediaAttribute(element, kAXTitleAttribute) as? String) ?? ""
}

private enum AccessibilityLimits {
    static let messageSeconds: Float = 0.25
    static let scan: Duration = .seconds(3)
    static let children = 40
}

private func mediaTree(pid: pid_t, title: String) -> (String, String)? {
    guard AXIsProcessTrusted() else { return nil }
    let app = AXUIElementCreateApplication(pid)
    guard AXUIElementSetMessagingTimeout(app, AccessibilityLimits.messageSeconds) == .success else { return nil }
    guard let windows = mediaAttribute(app, kAXWindowsAttribute) as? [AXUIElement] else { return nil }
    guard let window = windows.first(where: { title.isEmpty || mediaTitle($0) == title }) else { return nil }
    let name = mediaTitle(window)
    var lines = ["window: " + name]
    let deadline = ContinuousClock.now.advanced(by: AccessibilityLimits.scan)
    let children = mediaAttribute(window, kAXChildrenAttribute) as? [AXUIElement] ?? []
    for child in children.prefix(AccessibilityLimits.children) {
        guard ContinuousClock.now < deadline else { return nil }
        let role = mediaAttribute(child, kAXRoleAttribute) as? String ?? ""
        lines.append("- " + role + ": " + mediaTitle(child))
    }
    guard ContinuousClock.now < deadline else { return nil }
    return (name, lines.joined(separator: "\n"))
}

private struct MediaCapture: Encodable {
    var windowTitle = ""
    var screenshotDataUrl: String?
    var axTreeSummary: String?
    var error: String?
}

private func captureMedia(mode: String, title: String) async -> MediaCapture {
    var result = MediaCapture(windowTitle: title)
    if mode == "ax_tree" {
        guard let focused = NSWorkspace.shared.frontmostApplication,
              let (name, tree) = mediaTree(pid: focused.processIdentifier, title: title) else {
            result.error = "accessibility_unavailable"
            return result
        }
        result.windowTitle = name
        result.axTreeSummary = tree
        return result
    }
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let candidate = content.windows.first { window in
            guard window.windowLayer == 0, window.frame.width > 0, window.frame.height > 0 else { return false }
            let name = window.title ?? ""
            guard !name.isEmpty else { return false }
            return title.isEmpty || name.localizedCaseInsensitiveContains(title)
        }
        guard let window = candidate else {
            result.error = "window_unavailable"
            return result
        }
        result.windowTitle = window.title ?? ""
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let scale = min(captureBounds.width / window.frame.width, captureBounds.height / window.frame.height, captureScaleLimit)
        config.width = max(1, Int(window.frame.width * scale))
        config.height = max(1, Int(window.frame.height * scale))
        config.showsCursor = false
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else {
            result.error = "screenshot_encoding_failed"
            return result
        }
        result.screenshotDataUrl = "data:image/png;base64," + png.base64EncodedString()
        if mode == "both", let pid = window.owningApplication?.processID {
            result.axTreeSummary = mediaTree(pid: pid, title: result.windowTitle)?.1
        }
    } catch {
        result.error = "screen_capture_unavailable"
    }
    return result
}

typealias MediaCallback = @convention(c) (UInt, UnsafePointer<CChar>) -> Void

@_cdecl("solir_capture_media")
func solirCaptureMedia(_ mode: UnsafePointer<CChar>, _ target: UnsafePointer<CChar>,
                       _ context: UInt, _ callback: @escaping MediaCallback) {
    let kind = String(cString: mode)
    let title = String(cString: target)
    Task {
        let capture = await captureMedia(mode: kind, title: title)
        let body = (try? JSONEncoder().encode(capture)) ?? Data()
        String(decoding: body, as: UTF8.self).withCString { callback(context, $0) }
    }
}
