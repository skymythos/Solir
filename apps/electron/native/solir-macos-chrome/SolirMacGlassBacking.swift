import AppKit
import Foundation
import QuartzCore

struct SolirGlassRegionSpec: Decodable, Equatable {
    let id: String
    let x: Double
    let y: Double
    let width: Double
    let height: Double
    let cornerRadius: Double
}

final class SolirGlassBackdropHostView: NSView {
    private let canvasRimView = NSView(frame: .zero)
    private var glassViewsById: [String: NSGlassEffectView] = [:]
    private var activeRegions: [SolirGlassRegionSpec] = []

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer?.backgroundColor = NSColor.clear.cgColor
        autoresizingMask = [.width, .height]

        canvasRimView.wantsLayer = true
        canvasRimView.autoresizingMask = [.width, .height]
        canvasRimView.frame = bounds
        addSubview(canvasRimView)
        applyAppearanceStyle()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        nil
    }

    override func layout() {
        super.layout()
        syncRegionsLayout()
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        applyAppearanceStyle()
    }

    func updateRegions(_ regions: [SolirGlassRegionSpec]) {
        guard regions != activeRegions else {
            return
        }
        activeRegions = regions
        reconcileGlassViews()
        syncRegionsLayout()
    }

    func applyAppearanceStyle() {
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let canvasColor: CGColor
        if isDark {
            canvasColor = NSColor(srgbRed: 19 / 255, green: 19 / 255, blue: 20 / 255, alpha: 1.0).cgColor
        } else {
            canvasColor = NSColor(srgbRed: 248 / 255, green: 247 / 255, blue: 242 / 255, alpha: 1.0).cgColor
        }
        canvasRimView.layer?.backgroundColor = canvasColor
    }

    var glassViewCount: Int {
        glassViewsById.count
    }

    var currentRegions: [SolirGlassRegionSpec] {
        activeRegions
    }

    private func reconcileGlassViews() {
        let wantedIds = Set(activeRegions.map(\.id))
        for (id, view) in glassViewsById where !wantedIds.contains(id) {
            view.removeFromSuperview()
            glassViewsById.removeValue(forKey: id)
        }
        for region in activeRegions {
            if glassViewsById[region.id] != nil {
                continue
            }
            let glass = NSGlassEffectView(frame: .zero)
            glass.style = .regular
            glass.cornerRadius = CGFloat(max(0, region.cornerRadius))
            glass.wantsLayer = true
            addSubview(glass, positioned: .above, relativeTo: canvasRimView)
            glassViewsById[region.id] = glass
        }
    }

    private func syncRegionsLayout() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        canvasRimView.frame = bounds

        for region in activeRegions {
            guard let glass = glassViewsById[region.id] else {
                continue
            }
            let frame = appKitRect(fromTopLeft: region)
            let radius = CGFloat(max(0, min(region.cornerRadius, min(frame.width, frame.height) / 2)))
            glass.cornerRadius = radius
            if frame.width <= 1 || frame.height <= 1 {
                glass.isHidden = true
                continue
            }
            glass.isHidden = false
            if !rectsRoughlyEqual(glass.frame, frame) {
                glass.frame = frame
            }
        }
        CATransaction.commit()
    }

    private func appKitRect(fromTopLeft region: SolirGlassRegionSpec) -> CGRect {
        let w = CGFloat(max(0, region.width))
        let h = CGFloat(max(0, region.height))
        let x = CGFloat(region.x)
        let y = bounds.height - CGFloat(region.y) - h
        return CGRect(x: x, y: y, width: w, height: h)
    }

    private func rectsRoughlyEqual(_ lhs: CGRect, _ rhs: CGRect) -> Bool {
        abs(lhs.origin.x - rhs.origin.x) <= 0.5
            && abs(lhs.origin.y - rhs.origin.y) <= 0.5
            && abs(lhs.size.width - rhs.size.width) <= 0.5
            && abs(lhs.size.height - rhs.size.height) <= 0.5
    }
}

@MainActor
final class SolirMacGlassSession {
    let windowKey: Int64
    weak var window: NSWindow?
    weak var electronContentView: NSView?
    let backdropHost: SolirGlassBackdropHostView
    private var frameObserver: NSObjectProtocol?
    private var closeObserver: NSObjectProtocol?
    private var appearanceMode: String = "system"
    private var isUnmounted = false

    init(windowKey: Int64, window: NSWindow, electronContentView: NSView) {
        self.windowKey = windowKey
        self.window = window
        self.electronContentView = electronContentView
        self.backdropHost = SolirGlassBackdropHostView(frame: electronContentView.frame)
    }

    func mount() -> Bool {
        guard let window, let electronContentView else {
            return false
        }
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true

        backdropHost.frame = electronContentView.bounds
        if let firstSubview = electronContentView.subviews.first {
            electronContentView.addSubview(backdropHost, positioned: .below, relativeTo: firstSubview)
        } else {
            electronContentView.addSubview(backdropHost)
        }

        electronContentView.postsFrameChangedNotifications = true
        frameObserver = NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification,
            object: electronContentView,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.syncBackdropFrame()
            }
        }
        closeObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification,
            object: window,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else {
                    return
                }
                SolirMacGlassRegistry.shared.removeSession(key: self.windowKey)
            }
        }
        return true
    }

    func syncBackdropFrame() {
        guard let electronContentView else {
            return
        }
        let target = electronContentView.bounds
        if abs(backdropHost.frame.origin.x - target.origin.x) > 0.5
            || abs(backdropHost.frame.origin.y - target.origin.y) > 0.5
            || abs(backdropHost.frame.size.width - target.size.width) > 0.5
            || abs(backdropHost.frame.size.height - target.size.height) > 0.5
        {
            backdropHost.frame = target
        }
    }

    func setRegions(json: String) -> Bool {
        guard let data = json.data(using: .utf8),
              let parsed = try? JSONDecoder().decode([SolirGlassRegionSpec].self, from: data)
        else {
            return false
        }
        let sanitized = parsed.filter { region in
            !region.id.isEmpty && region.width.isFinite && region.height.isFinite
                && region.x.isFinite && region.y.isFinite && region.cornerRadius.isFinite
        }
        backdropHost.updateRegions(sanitized)
        return true
    }

    func setAppearance(_ mode: String) {
        appearanceMode = mode
        guard let window else {
            return
        }
        if mode == "light" {
            window.appearance = NSAppearance(named: .aqua)
        } else if mode == "dark" {
            window.appearance = NSAppearance(named: .darkAqua)
        } else {
            window.appearance = nil
        }
        backdropHost.applyAppearanceStyle()
    }

    func inspectLayoutJSON() -> String {
        let isOpaque = window?.isOpaque ?? true
        let closeBtn = window?.standardWindowButton(.closeButton)
        let closeRect = closeBtn?.convert(closeBtn?.bounds ?? .zero, to: nil) ?? .zero
        let winHeight = window?.frame.height ?? 0
        let regionPayload: [[String: Any]] = backdropHost.currentRegions.map { region in
            [
                "id": region.id,
                "x": region.x,
                "y": region.y,
                "width": region.width,
                "height": region.height,
                "cornerRadius": region.cornerRadius,
            ]
        }
        let payload: [String: Any] = [
            "mounted": !isUnmounted && backdropHost.superview != nil,
            "isOpaque": isOpaque,
            "appearance": appearanceMode,
            "glassViewCount": backdropHost.glassViewCount,
            "closeButtonX": closeRect.origin.x,
            "closeButtonTopY": winHeight - closeRect.maxY,
            "regions": regionPayload,
            "backdropBounds": [
                "x": backdropHost.frame.origin.x,
                "y": backdropHost.frame.origin.y,
                "width": backdropHost.frame.size.width,
                "height": backdropHost.frame.size.height,
            ],
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else {
            return "{}"
        }
        return json
    }

    func unmount() {
        guard !isUnmounted else {
            return
        }
        isUnmounted = true
        if let frameObserver {
            NotificationCenter.default.removeObserver(frameObserver)
            self.frameObserver = nil
        }
        if let closeObserver {
            NotificationCenter.default.removeObserver(closeObserver)
            self.closeObserver = nil
        }
        backdropHost.removeFromSuperview()
    }
}

@MainActor
final class SolirMacGlassRegistry {
    static let shared = SolirMacGlassRegistry()

    private var nextKey: Int64 = 1
    private var sessions: [Int64: SolirMacGlassSession] = [:]

    func mount(nsViewPtr: UnsafeMutableRawPointer?) -> Int64 {
        guard let nsViewPtr else {
            return 0
        }
        let view = Unmanaged<NSView>.fromOpaque(nsViewPtr).takeUnretainedValue()
        guard let window = view.window else {
            return 0
        }
        let key = nextKey
        nextKey += 1
        let session = SolirMacGlassSession(windowKey: key, window: window, electronContentView: view)
        guard session.mount() else {
            return 0
        }
        sessions[key] = session
        return key
    }

    func setRegions(key: Int64, json: String) -> Bool {
        guard let session = sessions[key] else {
            return false
        }
        return session.setRegions(json: json)
    }

    func setAppearance(key: Int64, mode: String) -> Bool {
        guard let session = sessions[key] else {
            return false
        }
        session.setAppearance(mode)
        return true
    }

    func inspectLayout(key: Int64) -> String {
        guard let session = sessions[key] else {
            return "{}"
        }
        return session.inspectLayoutJSON()
    }

    func windowNumber(key: Int64) -> Int64 {
        guard let session = sessions[key], let window = session.window else {
            return 0
        }
        return Int64(window.windowNumber)
    }

    @discardableResult
    func removeSession(key: Int64) -> Bool {
        guard let session = sessions.removeValue(forKey: key) else {
            return false
        }
        session.unmount()
        return true
    }
}

private func runOnMainSync<T>(_ work: @MainActor () -> T) -> T {
    if Thread.isMainThread {
        return MainActor.assumeIsolated(work)
    }
    var result: T?
    DispatchQueue.main.sync {
        result = MainActor.assumeIsolated(work)
    }
    return result!
}

@_cdecl("solir_glass_mount")
public func solir_glass_mount(_ nsViewPtr: UnsafeMutableRawPointer?) -> Int64 {
    runOnMainSync {
        SolirMacGlassRegistry.shared.mount(nsViewPtr: nsViewPtr)
    }
}

@_cdecl("solir_glass_set_regions")
public func solir_glass_set_regions(_ windowKey: Int64, _ jsonPtr: UnsafePointer<CChar>?) -> Int32 {
    guard let jsonPtr else {
        return -1
    }
    let json = String(cString: jsonPtr)
    let ok = runOnMainSync {
        SolirMacGlassRegistry.shared.setRegions(key: windowKey, json: json)
    }
    if ok {
        return 0
    }
    return -1
}

@_cdecl("solir_glass_set_appearance")
public func solir_glass_set_appearance(_ windowKey: Int64, _ modePtr: UnsafePointer<CChar>?) -> Int32 {
    guard let modePtr else {
        return -1
    }
    let mode = String(cString: modePtr)
    let ok = runOnMainSync {
        SolirMacGlassRegistry.shared.setAppearance(key: windowKey, mode: mode)
    }
    if ok {
        return 0
    }
    return -1
}

@_cdecl("solir_glass_unmount")
public func solir_glass_unmount(_ windowKey: Int64) -> Int32 {
    let ok = runOnMainSync {
        SolirMacGlassRegistry.shared.removeSession(key: windowKey)
    }
    if ok {
        return 0
    }
    return -1
}

@_cdecl("solir_glass_inspect_layout")
public func solir_glass_inspect_layout(_ windowKey: Int64) -> UnsafeMutablePointer<CChar>? {
    let json = runOnMainSync {
        SolirMacGlassRegistry.shared.inspectLayout(key: windowKey)
    }
    return strdup(json)
}

@_cdecl("solir_glass_get_window_number")
public func solir_glass_get_window_number(_ windowKey: Int64) -> Int64 {
    runOnMainSync {
        SolirMacGlassRegistry.shared.windowNumber(key: windowKey)
    }
}
