import AppKit
import Foundation

struct WorkAreaRect: Equatable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    init(_ rect: NSRect) {
        self.x = Double(rect.origin.x)
        self.y = Double(rect.origin.y)
        self.width = Double(rect.size.width)
        self.height = Double(rect.size.height)
    }

    var nsRect: NSRect {
        NSRect(x: x, y: y, width: width, height: height)
    }

    var isValid: Bool {
        x.isFinite && y.isFinite && width.isFinite && height.isFinite && width > 1 && height > 1
    }

    func roughlyEquals(_ other: WorkAreaRect, tolerance: Double = 1.5) -> Bool {
        abs(x - other.x) <= tolerance
            && abs(y - other.y) <= tolerance
            && abs(width - other.width) <= tolerance
            && abs(height - other.height) <= tolerance
    }

    func hasSameSize(as other: WorkAreaRect, tolerance: Double = 1.5) -> Bool {
        abs(width - other.width) <= tolerance && abs(height - other.height) <= tolerance
    }

    func clamped(
        into workArea: WorkAreaRect,
        minWidth: Double = 520,
        minHeight: Double = 560
    ) -> WorkAreaRect {
        let floorWidth = min(minWidth, workArea.width)
        let floorHeight = min(minHeight, workArea.height)
        let targetWidth = min(max(width, floorWidth), workArea.width)
        let targetHeight = min(max(height, floorHeight), workArea.height)
        let maxX = workArea.x + workArea.width - targetWidth
        let maxY = workArea.y + workArea.height - targetHeight
        let clampedX = min(max(x, workArea.x), maxX)
        let clampedY = min(max(y, workArea.y), maxY)
        return WorkAreaRect(x: clampedX, y: clampedY, width: targetWidth, height: targetHeight)
    }

    static func centeredDefault(
        in workArea: WorkAreaRect,
        defaultWidth: Double = 1380,
        defaultHeight: Double = 880
    ) -> WorkAreaRect {
        let targetWidth = min(defaultWidth, workArea.width)
        let targetHeight = min(defaultHeight, workArea.height)
        let centeredX = workArea.x + floor((workArea.width - targetWidth) / 2)
        let centeredY = workArea.y + floor((workArea.height - targetHeight) / 2)
        return WorkAreaRect(x: centeredX, y: centeredY, width: targetWidth, height: targetHeight)
    }
}

struct WorkAreaZoomMachine: Equatable {
    private(set) var isFilled = false
    private(set) var lastNormalFrame: WorkAreaRect?
    private(set) var restoreFrame: WorkAreaRect?
    private(set) var appliedWorkArea: WorkAreaRect?

    init(initialFrame: WorkAreaRect? = nil, initialWorkArea: WorkAreaRect? = nil) {
        guard let frame = initialFrame, frame.isValid else {
            return
        }
        if let workArea = initialWorkArea, workArea.isValid, frame.roughlyEquals(workArea) {
            isFilled = true
            appliedWorkArea = workArea
            restoreFrame = WorkAreaRect.centeredDefault(in: workArea)
            return
        }
        lastNormalFrame = frame
    }

    mutating func toggle(
        currentFrame: WorkAreaRect,
        workArea: WorkAreaRect,
        isFullScreen: Bool,
        isMiniaturized: Bool,
        isResizable: Bool
    ) -> WorkAreaRect? {
        guard !isFullScreen, !isMiniaturized, isResizable, currentFrame.isValid, workArea.isValid else {
            return nil
        }
        if isFilled || currentFrame.roughlyEquals(workArea) {
            let saved = restoreFrame ?? lastNormalFrame ?? WorkAreaRect.centeredDefault(in: workArea)
            let target: WorkAreaRect
            if saved.roughlyEquals(workArea) {
                target = WorkAreaRect.centeredDefault(in: workArea)
            } else {
                target = saved.clamped(into: workArea)
            }
            isFilled = false
            appliedWorkArea = nil
            lastNormalFrame = target
            restoreFrame = target
            return target
        }
        lastNormalFrame = currentFrame
        restoreFrame = currentFrame
        isFilled = true
        appliedWorkArea = workArea
        return workArea
    }

    mutating func reconcileWorkAreaChange(
        currentFrame: WorkAreaRect,
        workArea: WorkAreaRect,
        isFullScreen: Bool,
        isMiniaturized: Bool
    ) -> WorkAreaRect? {
        guard isFilled, !isFullScreen, !isMiniaturized, workArea.isValid else {
            return nil
        }
        appliedWorkArea = workArea
        if currentFrame.roughlyEquals(workArea) {
            return nil
        }
        return workArea
    }

    mutating func observeExternalGeometry(
        currentFrame: WorkAreaRect,
        previousFrame: WorkAreaRect?,
        workArea: WorkAreaRect,
        isFullScreen: Bool,
        isMiniaturized: Bool,
        inLiveResize: Bool
    ) -> WorkAreaRect? {
        guard !isFullScreen, !isMiniaturized, currentFrame.isValid, workArea.isValid else {
            return nil
        }
        if isFilled {
            if let applied = appliedWorkArea, !applied.roughlyEquals(workArea), !inLiveResize {
                appliedWorkArea = workArea
                if currentFrame.roughlyEquals(workArea) {
                    return nil
                }
                return workArea
            }
            if currentFrame.roughlyEquals(workArea) {
                appliedWorkArea = workArea
                return nil
            }
            isFilled = false
            appliedWorkArea = nil
            lastNormalFrame = currentFrame
            restoreFrame = currentFrame
            return nil
        }
        if currentFrame.roughlyEquals(workArea) {
            if restoreFrame == nil {
                restoreFrame = lastNormalFrame ?? WorkAreaRect.centeredDefault(in: workArea)
            }
            isFilled = true
            appliedWorkArea = workArea
            return nil
        }
        if lastNormalFrame == nil || inLiveResize {
            lastNormalFrame = currentFrame
            return nil
        }
        if let prev = previousFrame, currentFrame.hasSameSize(as: prev) {
            lastNormalFrame = currentFrame
        }
        return nil
    }
}

@MainActor
final class SolirMacWorkAreaZoomSession {
    let windowNumber: Int
    private weak var window: NSWindow?
    private var machine: WorkAreaZoomMachine
    private var lastObservedFrame: WorkAreaRect?
    private var isApplyingProgrammaticFrame = false
    private var observers: [NSObjectProtocol] = []
    private var isDetached = false

    init(window: NSWindow) {
        self.windowNumber = window.windowNumber
        self.window = window
        let initialFrame = WorkAreaRect(window.frame)
        let initialWorkArea = Self.resolveWorkArea(for: window)
        self.machine = WorkAreaZoomMachine(
            initialFrame: initialFrame,
            initialWorkArea: initialWorkArea
        )
        self.lastObservedFrame = initialFrame
        registerObservers(for: window)
    }

    var isFilled: Bool {
        machine.isFilled
    }

    func toggle() -> Int32 {
        guard let window, let workArea = Self.resolveWorkArea(for: window) else {
            return -1
        }
        let isFullScreen = window.styleMask.contains(.fullScreen)
        let isResizable = window.styleMask.contains(.resizable)
        guard let target = machine.toggle(
            currentFrame: WorkAreaRect(window.frame),
            workArea: workArea,
            isFullScreen: isFullScreen,
            isMiniaturized: window.isMiniaturized,
            isResizable: isResizable
        ) else {
            return -1
        }
        let shouldAnimate = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        applyFrame(target, to: window, animate: shouldAnimate)
        if machine.isFilled {
            return 1
        }
        return 0
    }

    func detach() {
        guard !isDetached else {
            return
        }
        isDetached = true
        for token in observers {
            NotificationCenter.default.removeObserver(token)
        }
        observers.removeAll()
    }

    private static func resolveWorkArea(for window: NSWindow) -> WorkAreaRect? {
        guard let screen = window.screen ?? NSScreen.main else {
            return nil
        }
        let rect = WorkAreaRect(screen.visibleFrame)
        if !rect.isValid {
            return nil
        }
        return rect
    }

    private func registerObservers(for window: NSWindow) {
        let center = NotificationCenter.default
        observers.append(
            center.addObserver(
                forName: NSApplication.didChangeScreenParametersNotification,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.handleWorkAreaChange()
                }
            }
        )
        observers.append(
            center.addObserver(
                forName: NSWindow.didChangeScreenNotification,
                object: window,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.handleWorkAreaChange()
                }
            }
        )
        observers.append(
            center.addObserver(
                forName: NSWindow.didResizeNotification,
                object: window,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.handleExternalGeometryChange()
                }
            }
        )
        observers.append(
            center.addObserver(
                forName: NSWindow.didMoveNotification,
                object: window,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.handleExternalGeometryChange()
                }
            }
        )
        observers.append(
            center.addObserver(
                forName: NSWindow.willCloseNotification,
                object: window,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else {
                        return
                    }
                    SolirMacWorkAreaZoomRegistry.shared.remove(windowNumber: self.windowNumber)
                }
            }
        )
    }

    private func handleWorkAreaChange() {
        guard !isApplyingProgrammaticFrame,
              let window,
              let workArea = Self.resolveWorkArea(for: window)
        else {
            return
        }
        let currentFrame = WorkAreaRect(window.frame)
        let isFullScreen = window.styleMask.contains(.fullScreen)
        guard let target = machine.reconcileWorkAreaChange(
            currentFrame: currentFrame,
            workArea: workArea,
            isFullScreen: isFullScreen,
            isMiniaturized: window.isMiniaturized
        ) else {
            lastObservedFrame = currentFrame
            return
        }
        applyFrame(target, to: window, animate: false)
    }

    private func handleExternalGeometryChange() {
        guard !isApplyingProgrammaticFrame,
              let window,
              let workArea = Self.resolveWorkArea(for: window)
        else {
            return
        }
        let currentFrame = WorkAreaRect(window.frame)
        let previous = lastObservedFrame
        lastObservedFrame = currentFrame
        let isFullScreen = window.styleMask.contains(.fullScreen)
        if let target = machine.observeExternalGeometry(
            currentFrame: currentFrame,
            previousFrame: previous,
            workArea: workArea,
            isFullScreen: isFullScreen,
            isMiniaturized: window.isMiniaturized,
            inLiveResize: window.inLiveResize
        ) {
            applyFrame(target, to: window, animate: false)
        }
    }

    private func applyFrame(_ target: WorkAreaRect, to window: NSWindow, animate: Bool) {
        isApplyingProgrammaticFrame = true
        defer {
            isApplyingProgrammaticFrame = false
            lastObservedFrame = WorkAreaRect(window.frame)
        }
        window.setFrame(target.nsRect, display: true, animate: animate)
    }
}

@MainActor
final class SolirMacWorkAreaZoomRegistry {
    static let shared = SolirMacWorkAreaZoomRegistry()

    private var sessions: [Int: SolirMacWorkAreaZoomSession] = [:]

    func ensureSession(nsViewPtr: UnsafeMutableRawPointer?) -> SolirMacWorkAreaZoomSession? {
        guard let nsViewPtr else {
            return nil
        }
        let view = Unmanaged<NSView>.fromOpaque(nsViewPtr).takeUnretainedValue()
        guard let window = view.window, window.windowNumber > 0 else {
            return nil
        }
        if let existing = sessions[window.windowNumber] {
            return existing
        }
        let session = SolirMacWorkAreaZoomSession(window: window)
        sessions[window.windowNumber] = session
        return session
    }

    func toggle(nsViewPtr: UnsafeMutableRawPointer?) -> Int32 {
        guard let session = ensureSession(nsViewPtr: nsViewPtr) else {
            return -1
        }
        return session.toggle()
    }

    func isFilled(nsViewPtr: UnsafeMutableRawPointer?) -> Bool {
        guard let nsViewPtr else {
            return false
        }
        let view = Unmanaged<NSView>.fromOpaque(nsViewPtr).takeUnretainedValue()
        guard let window = view.window, let session = sessions[window.windowNumber] else {
            return false
        }
        return session.isFilled
    }

    func remove(windowNumber: Int) {
        guard let session = sessions.removeValue(forKey: windowNumber) else {
            return
        }
        session.detach()
    }

    func unmountAll() {
        let all = Array(sessions.values)
        sessions.removeAll()
        for session in all {
            session.detach()
        }
    }
}

private func runZoomOnMainSync<T>(_ work: @MainActor () -> T) -> T {
    if Thread.isMainThread {
        return MainActor.assumeIsolated(work)
    }
    var result: T?
    DispatchQueue.main.sync {
        result = MainActor.assumeIsolated(work)
    }
    return result!
}

@_cdecl("solir_window_zoom_attach")
public func solir_window_zoom_attach(_ nsViewPtr: UnsafeMutableRawPointer?) -> Int64 {
    runZoomOnMainSync {
        guard let session = SolirMacWorkAreaZoomRegistry.shared.ensureSession(nsViewPtr: nsViewPtr) else {
            return 0
        }
        return Int64(session.windowNumber)
    }
}

@_cdecl("solir_window_zoom_toggle")
public func solir_window_zoom_toggle(_ nsViewPtr: UnsafeMutableRawPointer?) -> Int32 {
    runZoomOnMainSync {
        SolirMacWorkAreaZoomRegistry.shared.toggle(nsViewPtr: nsViewPtr)
    }
}

@_cdecl("solir_window_zoom_is_filled")
public func solir_window_zoom_is_filled(_ nsViewPtr: UnsafeMutableRawPointer?) -> Int32 {
    runZoomOnMainSync {
        if SolirMacWorkAreaZoomRegistry.shared.isFilled(nsViewPtr: nsViewPtr) {
            return 1
        }
        return 0
    }
}

@_cdecl("solir_window_zoom_unmount_all")
public func solir_window_zoom_unmount_all() {
    runZoomOnMainSync {
        SolirMacWorkAreaZoomRegistry.shared.unmountAll()
    }
}
