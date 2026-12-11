import AppKit
import Foundation
import SwiftUI

public typealias SolirIntentCCallback = @convention(c) (UnsafePointer<CChar>?, UnsafeMutableRawPointer?) -> Void
public typealias SolirReleaseCCallback = @convention(c) (UnsafeMutableRawPointer?) -> Void

final class SolirGlassResizeHandleView: NSView {
    var onDragDelta: ((CGFloat) -> Void)?
    var onDragEnded: (() -> Void)?

    private var dragStartScreenX: CGFloat?

    override var mouseDownCanMoveWindow: Bool {
        false
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func resetCursorRects() {
        super.resetCursorRects()
        addCursorRect(bounds, cursor: .resizeLeftRight)
    }

    override func mouseDown(with event: NSEvent) {
        dragStartScreenX = NSEvent.mouseLocation.x
    }

    override func mouseDragged(with event: NSEvent) {
        guard let startX = dragStartScreenX else {
            return
        }
        let currentX = NSEvent.mouseLocation.x
        let delta = currentX - startX
        dragStartScreenX = currentX
        onDragDelta?(delta)
    }

    override func mouseUp(with event: NSEvent) {
        dragStartScreenX = nil
        onDragEnded?()
    }
}

final class SolirFloatingChromeRootView: NSView {
    private let floatingInset: CGFloat = 0
    private let sidebarTrailingGutter: CGFloat = 0
    private let floatingCornerRadius: CGFloat = 0
    private let topBarHeight: CGFloat = 44
    private let minSidebarWidth: CGFloat = 220
    private let maxSidebarWidth: CGFloat = 320
    private let resizeHandleThickness: CGFloat = 6

    let glassSidebarView = NSGlassEffectView(frame: .zero)
    let sidebarSeparator = NSView(frame: .zero)
    let sidebarResizeHandle = SolirGlassResizeHandleView(frame: .zero)
    let titlebarDragContainer = NSView(frame: .zero)
    let leadingTopBarContainer = NSView(frame: .zero)
    let topBarContainer = NSView(frame: .zero)
    let quickMenuContainer = NSView(frame: .zero)
    let composerContainer = NSView(frame: .zero)

    weak var hostedElectronView: NSView?
    var onDetailBoundsChange: ((CGRect, NSEdgeInsets) -> Void)?
    var onCompactChanged: ((Bool) -> Void)?

    private(set) var sidebarCollapsed = false
    private(set) var sidebarWidth: CGFloat = 240
    private(set) var frameFightCorrections: Int = 0
    private(set) var composerVisible = true
    private(set) var quickMenuVisible = false
    private(set) var webModalActive = false
    private(set) var rightWorkbenchVisible = false
    private(set) var fullWorkbenchVisible = false
    private(set) var trailingPillVisible = true

    private var composerTotalHeight: CGFloat = 152
    private var composerCardHeight: CGFloat = 126
    private var quickMenuHeight: CGFloat = 320
    private var lastCompact = false
    private var lastReportedWindowRect: CGRect = .zero
    private var lastReportedInsets = NSEdgeInsets(top: -1, left: -1, bottom: -1, right: -1)
    private var isAdjustingHostedFrame = false

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        clipsToBounds = true

        titlebarDragContainer.wantsLayer = true
        titlebarDragContainer.layer?.backgroundColor = NSColor.clear.cgColor
        addSubview(titlebarDragContainer)

        leadingTopBarContainer.wantsLayer = true
        leadingTopBarContainer.layer?.backgroundColor = NSColor.clear.cgColor
        leadingTopBarContainer.isHidden = true
        addSubview(leadingTopBarContainer)

        topBarContainer.wantsLayer = true
        topBarContainer.layer?.backgroundColor = NSColor.clear.cgColor
        addSubview(topBarContainer)

        glassSidebarView.style = .regular
        glassSidebarView.cornerRadius = floatingCornerRadius
        glassSidebarView.wantsLayer = true
        addSubview(glassSidebarView)

        sidebarSeparator.wantsLayer = true
        addSubview(sidebarSeparator)

        sidebarResizeHandle.onDragDelta = { [weak self] delta in
            self?.adjustSidebarWidth(by: delta)
        }
        addSubview(sidebarResizeHandle)

        composerContainer.wantsLayer = true
        composerContainer.layer?.backgroundColor = NSColor.clear.cgColor
        addSubview(composerContainer)

        quickMenuContainer.wantsLayer = true
        quickMenuContainer.layer?.backgroundColor = NSColor.clear.cgColor
        quickMenuContainer.isHidden = true
        addSubview(quickMenuContainer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layout() {
        super.layout()
        syncLayout(animated: false)
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        applyAppearanceStyle()
    }

    func attachElectronView(_ electronView: NSView) {
        electronView.removeFromSuperview()
        electronView.translatesAutoresizingMaskIntoConstraints = true
        electronView.autoresizingMask = []
        addSubview(electronView, positioned: .below, relativeTo: titlebarDragContainer)
        hostedElectronView = electronView
        applyAppearanceStyle()
        syncLayout(animated: false)
    }

    func setSidebarContentView(_ content: NSView) {
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.clear.cgColor
        glassSidebarView.contentView = content
    }

    func setTitlebarDragContentView(_ content: NSView) {
        embedClearView(content, into: titlebarDragContainer)
    }

    func setLeadingTopBarContentView(_ content: NSView) {
        embedClearView(content, into: leadingTopBarContainer)
    }

    func setTopBarContentView(_ content: NSView) {
        embedClearView(content, into: topBarContainer)
    }

    func setQuickMenuContentView(_ content: NSView) {
        embedClearView(content, into: quickMenuContainer)
    }

    func setComposerContentView(_ content: NSView) {
        embedClearView(content, into: composerContainer)
    }

    func setSidebarCollapsed(_ collapsed: Bool, animated: Bool) {
        guard sidebarCollapsed != collapsed else {
            return
        }
        sidebarCollapsed = collapsed
        syncLayout(animated: animated)
    }

    func setQuickMenuVisible(_ visible: Bool) {
        guard quickMenuVisible != visible else {
            return
        }
        quickMenuVisible = visible
        syncLayout(animated: false)
    }

    func updateComposerGeometry(totalHeight: CGFloat, cardHeight: CGFloat) {
        let clampedTotal = max(110, min(totalHeight, bounds.height - topBarHeight - 24))
        let clampedCard = max(90, min(cardHeight, 260))
        guard abs(clampedTotal - composerTotalHeight) > 1 || abs(clampedCard - composerCardHeight) > 1 else {
            return
        }
        composerTotalHeight = clampedTotal
        composerCardHeight = clampedCard
        syncLayout(animated: false)
    }

    func updateQuickMenuHeight(_ height: CGFloat) {
        let clamped = max(180, min(height, bounds.height - topBarHeight - 24))
        guard abs(clamped - quickMenuHeight) > 1 else {
            return
        }
        quickMenuHeight = clamped
        syncLayout(animated: false)
    }

    func syncProjectionLayout(
        composerVisible: Bool,
        workbenchVisible: Bool,
        fullWorkbenchVisible: Bool,
        trailingPillVisible: Bool,
        webModalActive: Bool
    ) {
        let layoutChanged = self.composerVisible != composerVisible
            || self.rightWorkbenchVisible != workbenchVisible
            || self.fullWorkbenchVisible != fullWorkbenchVisible
            || self.trailingPillVisible != trailingPillVisible
            || self.webModalActive != webModalActive
        guard layoutChanged else {
            return
        }
        let zChanged = self.webModalActive != webModalActive
        self.composerVisible = composerVisible
        self.rightWorkbenchVisible = workbenchVisible
        self.fullWorkbenchVisible = fullWorkbenchVisible
        self.trailingPillVisible = trailingPillVisible
        self.webModalActive = webModalActive
        if zChanged {
            updateElectronZOrder()
        }
        syncLayout(animated: false)
    }

    func applyAppearanceStyle() {
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let canvasColor: CGColor
        let separatorColor: CGColor
        if isDark {
            canvasColor = NSColor(srgbRed: 24 / 255, green: 24 / 255, blue: 24 / 255, alpha: 1.0).cgColor
            separatorColor = NSColor.white.withAlphaComponent(0.09).cgColor
        } else {
            canvasColor = NSColor(srgbRed: 248 / 255, green: 247 / 255, blue: 242 / 255, alpha: 1.0).cgColor
            separatorColor = NSColor(srgbRed: 230 / 255, green: 228 / 255, blue: 220 / 255, alpha: 1.0).cgColor
        }
        layer?.backgroundColor = canvasColor
        sidebarSeparator.layer?.backgroundColor = separatorColor
    }

    func computedDetailInsets() -> NSEdgeInsets {
        let isCompact = bounds.width < 768
        let showSidebar = !sidebarCollapsed && !isCompact
        let leftInset: CGFloat
        if showSidebar {
            leftInset = floatingInset + sidebarWidth + sidebarTrailingGutter
        } else {
            leftInset = 0
        }
        let bottomInset: CGFloat
        if composerVisible && !webModalActive {
            bottomInset = composerCardHeight + 22
        } else {
            bottomInset = 0
        }
        return NSEdgeInsets(top: topBarHeight, left: leftInset, bottom: bottomInset, right: 0)
    }

    func targetDetailRect() -> NSRect {
        let insets = computedDetailInsets()
        let width = max(0, bounds.width - insets.left)
        return NSRect(x: insets.left, y: 0, width: width, height: bounds.height)
    }

    func syncLayout(animated: Bool) {
        let isCompact = bounds.width < 768
        if isCompact != lastCompact {
            lastCompact = isCompact
            onCompactChanged?(isCompact)
        }
        let showSidebar = !sidebarCollapsed && !isCompact
        let leftInset: CGFloat
        if showSidebar {
            leftInset = floatingInset + sidebarWidth + sidebarTrailingGutter
        } else {
            leftInset = 0
        }

        let sidebarTarget = targetSidebarFrame(visible: showSidebar)
        let sidebarAlpha: CGFloat
        if showSidebar {
            sidebarAlpha = 1
        } else {
            sidebarAlpha = 0
        }
        if showSidebar {
            glassSidebarView.isHidden = false
        }

        if animated {
            NSAnimationContext.runAnimationGroup(
                { context in
                    context.duration = 0.22
                    context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                    glassSidebarView.animator().frame = sidebarTarget
                    glassSidebarView.animator().alphaValue = sidebarAlpha
                },
                completionHandler: { [weak self] in
                    MainActor.assumeIsolated {
                        guard let self else {
                            return
                        }
                        if self.sidebarCollapsed || self.bounds.width < 768 {
                            self.glassSidebarView.isHidden = true
                        }
                    }
                }
            )
        } else {
            if !rectsRoughlyEqual(glassSidebarView.frame, sidebarTarget) {
                glassSidebarView.frame = sidebarTarget
            }
            glassSidebarView.alphaValue = sidebarAlpha
            glassSidebarView.isHidden = !showSidebar
        }

        sidebarSeparator.isHidden = !showSidebar
        sidebarSeparator.frame = NSRect(
            x: sidebarWidth - 1,
            y: 0,
            width: 1,
            height: bounds.height
        )

        sidebarResizeHandle.isHidden = !showSidebar
        sidebarResizeHandle.frame = NSRect(
            x: floatingInset + sidebarWidth - resizeHandleThickness / 2,
            y: 0,
            width: resizeHandleThickness,
            height: bounds.height
        )

        let detailWidth = max(0, bounds.width - leftInset)
        let effectiveWbWidth = resolvedEffectiveWorkbenchWidth(detailWidth: detailWidth)
        let chatColumnWidth = max(320, detailWidth - effectiveWbWidth)

        let trailingWidth: CGFloat = 76
        let trailingHeight: CGFloat = 32
        let trailingY = max(0, bounds.height - 8 - trailingHeight)
        let topBarFrame = NSRect(
            x: max(leftInset, bounds.width - trailingWidth - 12),
            y: trailingY,
            width: trailingWidth,
            height: trailingHeight
        )
        if !rectsRoughlyEqual(topBarContainer.frame, topBarFrame) {
            topBarContainer.frame = topBarFrame
        }
        topBarContainer.isHidden = !trailingPillVisible || webModalActive

        let showLeadingCapsule = !showSidebar && !webModalActive
        let leadingFrame = NSRect(x: 84, y: trailingY, width: 76, height: trailingHeight)
        if !rectsRoughlyEqual(leadingTopBarContainer.frame, leadingFrame) {
            leadingTopBarContainer.frame = leadingFrame
        }
        leadingTopBarContainer.isHidden = !showLeadingCapsule

        let dragStartX: CGFloat
        if showLeadingCapsule {
            dragStartX = leadingFrame.maxX + 8
        } else {
            dragStartX = leftInset
        }
        let dragEndX: CGFloat
        if rightWorkbenchVisible {
            dragEndX = bounds.width - effectiveWbWidth
        } else if trailingPillVisible {
            dragEndX = topBarFrame.minX - 8
        } else {
            dragEndX = bounds.width
        }
        let dragWidth = max(0, dragEndX - dragStartX)
        let dragFrame = NSRect(
            x: dragStartX,
            y: max(0, bounds.height - topBarHeight),
            width: dragWidth,
            height: topBarHeight
        )
        if !rectsRoughlyEqual(titlebarDragContainer.frame, dragFrame) {
            titlebarDragContainer.frame = dragFrame
        }
        titlebarDragContainer.isHidden = fullWorkbenchVisible || webModalActive || dragWidth < 20

        let composerFrameWidth = min(680, max(300, chatColumnWidth - 32))
        let composerX = leftInset + max(0, (chatColumnWidth - composerFrameWidth) / 2)
        let composerFrame = NSRect(
            x: composerX,
            y: 0,
            width: composerFrameWidth,
            height: min(composerTotalHeight, max(110, bounds.height - topBarHeight - 8))
        )
        if !rectsRoughlyEqual(composerContainer.frame, composerFrame) {
            composerContainer.frame = composerFrame
        }
        composerContainer.isHidden = !composerVisible || webModalActive

        let quickMenuWidth: CGFloat = 292
        let quickMenuFrame = NSRect(
            x: max(10, bounds.width - quickMenuWidth - 4),
            y: max(10, trailingY - quickMenuHeight + 6),
            width: quickMenuWidth,
            height: quickMenuHeight
        )
        if !rectsRoughlyEqual(quickMenuContainer.frame, quickMenuFrame) {
            quickMenuContainer.frame = quickMenuFrame
        }
        quickMenuContainer.isHidden = !quickMenuVisible || webModalActive

        syncHostedElectronFrame()
    }

    func syncHostedElectronFrame() {
        if let electronView = hostedElectronView, !isAdjustingHostedFrame {
            isAdjustingHostedFrame = true
            if !rectsRoughlyEqual(electronView.frame, bounds) {
                electronView.frame = bounds
            }
            isAdjustingHostedFrame = false
        }

        let insets = computedDetailInsets()
        let detailInWindow = convert(targetDetailRect(), to: nil)
        if !rectsRoughlyEqual(lastReportedWindowRect, detailInWindow) || !insetsRoughlyEqual(lastReportedInsets, insets) {
            lastReportedWindowRect = detailInWindow
            lastReportedInsets = insets
            onDetailBoundsChange?(detailInWindow, insets)
        }
    }

    func correctIfElectronFoughtFrame() {
        guard let electronView = hostedElectronView, !isAdjustingHostedFrame else {
            return
        }
        if !rectsRoughlyEqual(electronView.frame, bounds) {
            frameFightCorrections += 1
            isAdjustingHostedFrame = true
            electronView.frame = bounds
            isAdjustingHostedFrame = false
        }
    }

    private func updateElectronZOrder() {
        guard let electronView = hostedElectronView else {
            return
        }
        electronView.removeFromSuperview()
        if webModalActive {
            addSubview(electronView, positioned: .above, relativeTo: quickMenuContainer)
        } else {
            addSubview(electronView, positioned: .below, relativeTo: titlebarDragContainer)
        }
        electronView.frame = bounds
    }

    private func embedClearView(_ content: NSView, into container: NSView) {
        for sub in container.subviews {
            sub.removeFromSuperview()
        }
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.clear.cgColor
        content.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            content.topAnchor.constraint(equalTo: container.topAnchor),
            content.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }

    private func targetSidebarFrame(visible: Bool) -> NSRect {
        let height = max(0, bounds.height - floatingInset * 2)
        if visible {
            return NSRect(x: floatingInset, y: floatingInset, width: sidebarWidth, height: height)
        }
        return NSRect(x: -(sidebarWidth + floatingInset), y: floatingInset, width: sidebarWidth, height: height)
    }

    private func resolvedEffectiveWorkbenchWidth(detailWidth: CGFloat) -> CGFloat {
        if !rightWorkbenchVisible || bounds.width < 1024 {
            return 0
        }
        let half = floor(detailWidth * 0.50)
        return min(680, max(420, half))
    }

    private func adjustSidebarWidth(by delta: CGFloat) {
        let maxAllowed = min(maxSidebarWidth, max(minSidebarWidth, bounds.width * 0.42))
        let clamped = min(max(sidebarWidth + delta, minSidebarWidth), maxAllowed)
        guard abs(clamped - sidebarWidth) >= 0.5 else {
            return
        }
        sidebarWidth = clamped
        syncLayout(animated: false)
    }

    private func rectsRoughlyEqual(_ lhs: CGRect, _ rhs: CGRect) -> Bool {
        abs(lhs.origin.x - rhs.origin.x) <= 0.5
            && abs(lhs.origin.y - rhs.origin.y) <= 0.5
            && abs(lhs.size.width - rhs.size.width) <= 0.5
            && abs(lhs.size.height - rhs.size.height) <= 0.5
    }

    private func insetsRoughlyEqual(_ lhs: NSEdgeInsets, _ rhs: NSEdgeInsets) -> Bool {
        abs(lhs.top - rhs.top) <= 0.5
            && abs(lhs.left - rhs.left) <= 0.5
            && abs(lhs.bottom - rhs.bottom) <= 0.5
            && abs(lhs.right - rhs.right) <= 0.5
    }
}

final class SolirFloatingChromeViewController: NSViewController {
    let rootView = SolirFloatingChromeRootView(frame: NSRect(x: 0, y: 0, width: 1380, height: 880))

    override func loadView() {
        view = rootView
    }
}

@MainActor
final class SolirMacChromeSession: NSObject {
    let windowKey: Int64
    let windowIdentifier: ObjectIdentifier
    let store = SolirMacChromeStore()

    private weak var targetWindow: NSWindow?
    private var originalElectronContentView: NSView?
    private var originalStyleMask: NSWindow.StyleMask = []
    private var chromeVC: SolirFloatingChromeViewController?
    private var sidebarVC: NSHostingController<SolirMacChromeSidebarView>?
    private var titlebarDragVC: NSHostingController<SolirMacChromeDragStripView>?
    private var leadingTopBarVC: NSHostingController<SolirMacChromeLeadingBarView>?
    private var topBarVC: NSHostingController<SolirMacChromeTopBarView>?
    private var quickMenuVC: NSHostingController<SolirMacChromeQuickMenuView>?
    private var composerVC: NSHostingController<SolirMacChromeComposerView>?
    private var observers: [NSObjectProtocol] = []
    private var mounted = false

    private var intentCallback: SolirIntentCCallback?
    private var releaseCallback: SolirReleaseCCallback?
    private var callbackContext: UnsafeMutableRawPointer?
    var onDidUnmount: ((ObjectIdentifier, Int64) -> Void)?

    init(
        windowKey: Int64,
        window: NSWindow,
        electronView: NSView,
        intentCallback: SolirIntentCCallback?,
        releaseCallback: SolirReleaseCCallback?,
        context: UnsafeMutableRawPointer?
    ) {
        self.windowKey = windowKey
        self.windowIdentifier = ObjectIdentifier(window)
        self.targetWindow = window
        self.originalElectronContentView = electronView
        self.originalStyleMask = window.styleMask
        self.intentCallback = intentCallback
        self.releaseCallback = releaseCallback
        self.callbackContext = context
        super.init()

        store.onIntent = { [weak self] json in
            self?.forwardIntentToC(json)
        }
        store.onProjectionUpdated = { [weak self] previous, current in
            self?.syncFromProjection(previous: previous, current: current)
        }
        store.onSidebarToggleRequested = { [weak self] in
            _ = self?.toggleSidebar()
        }
        store.onQuickMenuVisibilityChanged = { [weak self] visible in
            self?.chromeVC?.rootView.setQuickMenuVisible(visible)
        }
    }

    func mount() {
        guard !mounted, let window = targetWindow, let electronView = originalElectronContentView else {
            return
        }

        let savedFrame = window.frame
        let hostVC = SolirFloatingChromeViewController()
        let sVC = NSHostingController(rootView: SolirMacChromeSidebarView(store: store))
        let dVC = NSHostingController(rootView: SolirMacChromeDragStripView())
        let lVC = NSHostingController(rootView: SolirMacChromeLeadingBarView(store: store))
        let tVC = NSHostingController(rootView: SolirMacChromeTopBarView(store: store))
        let qVC = NSHostingController(
            rootView: SolirMacChromeQuickMenuView(
                store: store,
                onMeasuredHeightChanged: { [weak hostVC] nextHeight in
                    hostVC?.rootView.updateQuickMenuHeight(nextHeight)
                }
            )
        )
        let cVC = NSHostingController(
            rootView: SolirMacChromeComposerView(
                store: store,
                onDockGeometryChanged: { [weak hostVC] totalHeight, cardHeight in
                    hostVC?.rootView.updateComposerGeometry(totalHeight: totalHeight, cardHeight: cardHeight)
                }
            )
        )

        hostVC.addChild(sVC)
        hostVC.addChild(dVC)
        hostVC.addChild(lVC)
        hostVC.addChild(tVC)
        hostVC.addChild(qVC)
        hostVC.addChild(cVC)
        hostVC.rootView.setSidebarContentView(sVC.view)
        hostVC.rootView.setTitlebarDragContentView(dVC.view)
        hostVC.rootView.setLeadingTopBarContentView(lVC.view)
        hostVC.rootView.setTopBarContentView(tVC.view)
        hostVC.rootView.setQuickMenuContentView(qVC.view)
        hostVC.rootView.setComposerContentView(cVC.view)
        hostVC.view.frame = NSRect(origin: .zero, size: savedFrame.size)

        hostVC.rootView.onDetailBoundsChange = { [weak self] rect, insets in
            self?.emitDetailBounds(rect: rect, insets: insets)
        }
        hostVC.rootView.onCompactChanged = { [weak self] isCompact in
            self?.store.isCompactWindow = isCompact
        }

        window.styleMask.insert(.fullSizeContentView)
        window.title = "Solir"
        window.titleVisibility = .hidden
        window.toolbar = nil
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none

        window.contentViewController = hostVC
        hostVC.rootView.attachElectronView(electronView)

        chromeVC = hostVC
        sidebarVC = sVC
        titlebarDragVC = dVC
        leadingTopBarVC = lVC
        topBarVC = tVC
        quickMenuVC = qVC
        composerVC = cVC
        mounted = true

        window.setFrame(savedFrame, display: true)
        hostVC.view.layoutSubtreeIfNeeded()
        hostVC.rootView.syncLayout(animated: false)

        installObservers(window: window, electronView: electronView)
    }

    func updateProjection(json: String) -> Int32 {
        if store.applyProjectionJSON(json) {
            return 0
        }
        return -1
    }

    func setAppearance(mode: String) {
        let scheme = SolirChromeColorScheme.parse(mode)
        store.projection.themePreference = scheme
        applyAppearance(scheme: scheme)
    }

    func toggleSidebar() -> Int32 {
        guard let root = chromeVC?.rootView else {
            return -1
        }
        let nextCollapsed = !root.sidebarCollapsed
        store.sidebarCollapsed = nextCollapsed
        root.setSidebarCollapsed(nextCollapsed, animated: true)
        return 0
    }

    func toggleInspector() -> Int32 {
        store.toggleWorkbenchSurface()
        return 0
    }

    func unmount() {
        for token in observers {
            NotificationCenter.default.removeObserver(token)
        }
        observers.removeAll()

        if mounted, let window = targetWindow, let electronView = originalElectronContentView {
            let savedFrame = window.frame
            electronView.removeFromSuperview()
            window.contentViewController = nil
            window.contentView = electronView
            electronView.frame = window.contentLayoutRect
            window.styleMask = originalStyleMask
            window.setFrame(savedFrame, display: false)
        }

        mounted = false
        chromeVC = nil
        sidebarVC = nil
        titlebarDragVC = nil
        leadingTopBarVC = nil
        topBarVC = nil
        quickMenuVC = nil
        composerVC = nil
        originalElectronContentView = nil
        targetWindow = nil

        intentCallback = nil
        let release = releaseCallback
        let ctx = callbackContext
        releaseCallback = nil
        callbackContext = nil
        if let release, let ctx {
            release(ctx)
        }

        let notify = onDidUnmount
        onDidUnmount = nil
        notify?(windowIdentifier, windowKey)
    }

    func windowNumber() -> Int64 {
        guard let window = targetWindow else {
            return -1
        }
        return Int64(window.windowNumber)
    }

    func inspectLayoutJSON() -> String {
        guard let window = targetWindow,
              let root = chromeVC?.rootView,
              let electronView = originalElectronContentView else {
            return "{}"
        }

        let sidebarFrame = root.glassSidebarView.convert(root.glassSidebarView.bounds, to: nil)
        let topBarFrame = root.topBarContainer.convert(root.topBarContainer.bounds, to: nil)
        let composerFrame = root.composerContainer.convert(root.composerContainer.bounds, to: nil)
        let detailFrame = root.convert(root.targetDetailRect(), to: nil)
        let detailClipTopLeft: [String: Double] = [
            "x": Double(detailFrame.origin.x),
            "y": Double(window.frame.height - (detailFrame.origin.y + detailFrame.height)),
            "width": Double(detailFrame.size.width),
            "height": Double(detailFrame.size.height),
        ]
        let electronFrameInWindow = electronView.convert(electronView.bounds, to: nil)
        let insets = root.computedDetailInsets()

        let payload: [String: Any] = [
            "windowKey": windowKey,
            "windowNumber": window.windowNumber,
            "windowFrame": rectDict(window.frame),
            "floatingLiquidGlass": true,
            "nativeComposerMounted": !root.composerContainer.isHidden,
            "sidebarCornerRadius": Double(root.glassSidebarView.cornerRadius),
            "sidebarCollapsed": root.sidebarCollapsed,
            "quickMenuVisible": root.quickMenuVisible,
            "sidebarFrameInWindow": rectDict(sidebarFrame),
            "topBarFrameInWindow": rectDict(topBarFrame),
            "composerFrameInWindow": rectDict(composerFrame),
            "detailFrameInWindow": rectDict(detailFrame),
            "detailClipTopLeft": detailClipTopLeft,
            "detailSafeAreaInsets": [
                "top": Double(insets.top),
                "left": Double(insets.left),
                "bottom": Double(insets.bottom),
                "right": Double(insets.right),
            ],
            "electronFrameInWindow": rectDict(electronFrameInWindow),
            "frameFightCorrections": root.frameFightCorrections,
        ]

        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }

    private func syncFromProjection(previous: SolirChromeProjection, current: SolirChromeProjection) {
        if previous.themePreference != current.themePreference {
            applyAppearance(scheme: current.themePreference)
        }
        if previous.sidebarOpenDesktop != current.sidebarOpenDesktop, let root = chromeVC?.rootView {
            let shouldCollapse = !current.sidebarOpenDesktop
            if root.sidebarCollapsed != shouldCollapse {
                store.sidebarCollapsed = shouldCollapse
                root.setSidebarCollapsed(shouldCollapse, animated: true)
            }
        }
        let showSplitWorkbench = current.workspaceLayoutMode == "split" && current.workbenchOpen
        let workbenchVisible = current.activeTab == "chat" && (showSplitWorkbench || current.sideChatOpen)
        let hasActiveFullToolTab = current.workspaceLayoutMode == "full"
            && current.workspaceTabs.contains { tab in
                tab.id == current.activeWorkspaceTabId
            }
        let fullWorkbenchVisible = current.activeTab == "chat" && hasActiveFullToolTab
        let composerVisible = current.activeTab == "chat" && !hasActiveFullToolTab
        let modalActive = current.hasWebModalOpen || current.activeApprovalModalId != nil
        chromeVC?.rootView.syncProjectionLayout(
            composerVisible: composerVisible,
            workbenchVisible: workbenchVisible,
            fullWorkbenchVisible: fullWorkbenchVisible,
            trailingPillVisible: current.activeTab == "chat" && !workbenchVisible && !fullWorkbenchVisible,
            webModalActive: modalActive
        )
    }

    private func applyAppearance(scheme: SolirChromeColorScheme) {
        guard let window = targetWindow else {
            return
        }
        window.appearance = scheme.appearanceName.flatMap(NSAppearance.init(named:))
        chromeVC?.rootView.applyAppearanceStyle()
    }

    private func installObservers(window: NSWindow, electronView: NSView) {
        let nc = NotificationCenter.default

        electronView.postsFrameChangedNotifications = true
        let frameTok = nc.addObserver(
            forName: NSView.frameDidChangeNotification,
            object: electronView,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.chromeVC?.rootView.correctIfElectronFoughtFrame()
            }
        }
        observers.append(frameTok)

        let windowEvents: [Notification.Name] = [
            NSWindow.didResizeNotification,
            NSWindow.didEndLiveResizeNotification,
            NSWindow.didMoveNotification,
            NSWindow.didBecomeKeyNotification,
            NSWindow.didExitFullScreenNotification,
        ]
        for eventName in windowEvents {
            let tok = nc.addObserver(
                forName: eventName,
                object: window,
                queue: .main
            ) { [weak self, weak window] _ in
                MainActor.assumeIsolated {
                    guard let self, let window else {
                        return
                    }
                    SolirWindowMaximizeController.shared.syncState(for: window)
                    self.chromeVC?.rootView.syncLayout(animated: false)
                }
            }
            observers.append(tok)
        }

        let closeTok = nc.addObserver(
            forName: NSWindow.willCloseNotification,
            object: window,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.unmount()
            }
        }
        observers.append(closeTok)
    }

    private func emitDetailBounds(rect: CGRect, insets: NSEdgeInsets) {
        guard let window = targetWindow else {
            return
        }
        let yTop = window.frame.height - (rect.origin.y + rect.height)
        store.dispatchIntent([
            "kind": "detail.boundsChanged",
            "x": Int(round(rect.origin.x)),
            "y": Int(round(yTop)),
            "width": max(0, Int(round(rect.width))),
            "height": max(0, Int(round(rect.height))),
            "topInset": Int(round(insets.top)),
            "leftInset": Int(round(insets.left)),
            "rightInset": Int(round(insets.right)),
            "bottomInset": Int(round(insets.bottom)),
        ])
    }

    private func forwardIntentToC(_ json: String) {
        guard let callback = intentCallback else {
            return
        }
        let ctx = callbackContext
        json.withCString { cstr in
            callback(cstr, ctx)
        }
    }

    private func rectDict(_ rect: CGRect) -> [String: Double] {
        [
            "x": Double(rect.origin.x),
            "y": Double(rect.origin.y),
            "width": Double(rect.size.width),
            "height": Double(rect.size.height),
        ]
    }
}

@MainActor
final class SolirMacChromeRegistry {
    static let shared = SolirMacChromeRegistry()

    private var nextWindowKey: Int64 = 1
    private var sessionsByWindow: [ObjectIdentifier: SolirMacChromeSession] = [:]
    private var windowIdByKey: [Int64: ObjectIdentifier] = [:]

    private init() {}

    func mount(
        nsViewRawPtr: UnsafeMutableRawPointer,
        intentCallback: SolirIntentCCallback?,
        releaseCallback: SolirReleaseCCallback?,
        context: UnsafeMutableRawPointer?
    ) -> Int64 {
        let electronView = Unmanaged<NSView>.fromOpaque(nsViewRawPtr).takeUnretainedValue()
        guard let window = electronView.window else {
            return 0
        }

        let winId = ObjectIdentifier(window)
        if let existing = sessionsByWindow[winId] {
            existing.unmount()
        }

        let key = nextWindowKey
        nextWindowKey += 1

        let session = SolirMacChromeSession(
            windowKey: key,
            window: window,
            electronView: electronView,
            intentCallback: intentCallback,
            releaseCallback: releaseCallback,
            context: context
        )
        session.onDidUnmount = { [weak self] id, handleKey in
            self?.removeEntry(windowId: id, key: handleKey)
        }
        sessionsByWindow[winId] = session
        windowIdByKey[key] = winId
        session.mount()
        return key
    }

    func session(for key: Int64) -> SolirMacChromeSession? {
        guard let winId = windowIdByKey[key] else {
            return nil
        }
        return sessionsByWindow[winId]
    }

    private func removeEntry(windowId: ObjectIdentifier, key: Int64) {
        windowIdByKey.removeValue(forKey: key)
        if sessionsByWindow[windowId]?.windowKey == key {
            sessionsByWindow.removeValue(forKey: windowId)
        }
    }
}

private func runOnMainSync<T: Sendable>(_ block: @MainActor () -> T) -> T {
    if Thread.isMainThread {
        return MainActor.assumeIsolated {
            block()
        }
    }
    return DispatchQueue.main.sync {
        MainActor.assumeIsolated {
            block()
        }
    }
}

@_cdecl("solir_chrome_mount")
public func solirChromeMount(
    nsViewPtr: UnsafeMutableRawPointer?,
    intentCallback: SolirIntentCCallback?,
    releaseCallback: SolirReleaseCCallback?,
    context: UnsafeMutableRawPointer?
) -> Int64 {
    guard let nsViewPtr else {
        return 0
    }
    let addr = UInt(bitPattern: nsViewPtr)
    let ctxAddr = context.map { UInt(bitPattern: $0) }
    return runOnMainSync {
        guard let restoredView = UnsafeMutableRawPointer(bitPattern: addr) else {
            return 0
        }
        let restoredCtx = ctxAddr.flatMap { UnsafeMutableRawPointer(bitPattern: $0) }
        return SolirMacChromeRegistry.shared.mount(
            nsViewRawPtr: restoredView,
            intentCallback: intentCallback,
            releaseCallback: releaseCallback,
            context: restoredCtx
        )
    }
}

@_cdecl("solir_chrome_update_projection")
public func solirChromeUpdateProjection(windowKey: Int64, jsonPtr: UnsafePointer<CChar>?) -> Int32 {
    guard let jsonPtr else {
        return -1
    }
    let json = String(cString: jsonPtr)
    return runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return -1
        }
        return session.updateProjection(json: json)
    }
}

@_cdecl("solir_chrome_unmount")
public func solirChromeUnmount(windowKey: Int64) -> Int32 {
    runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return -1
        }
        session.unmount()
        return 0
    }
}

@_cdecl("solir_chrome_toggle_sidebar")
public func solirChromeToggleSidebar(windowKey: Int64) -> Int32 {
    runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return -1
        }
        return session.toggleSidebar()
    }
}

@_cdecl("solir_chrome_toggle_inspector")
public func solirChromeToggleInspector(windowKey: Int64) -> Int32 {
    runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return -1
        }
        return session.toggleInspector()
    }
}

@_cdecl("solir_chrome_set_appearance")
public func solirChromeSetAppearance(windowKey: Int64, modePtr: UnsafePointer<CChar>?) -> Int32 {
    guard let modePtr else {
        return -1
    }
    let mode = String(cString: modePtr)
    return runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return -1
        }
        session.setAppearance(mode: mode)
        return 0
    }
}

@_cdecl("solir_chrome_inspect_layout")
public func solirChromeInspectLayout(windowKey: Int64) -> UnsafeMutablePointer<CChar>? {
    let json = runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return "{}"
        }
        return session.inspectLayoutJSON()
    }
    return strdup(json)
}

@_cdecl("solir_chrome_get_window_number")
public func solirChromeGetWindowNumber(windowKey: Int64) -> Int64 {
    runOnMainSync {
        guard let session = SolirMacChromeRegistry.shared.session(for: windowKey) else {
            return -1
        }
        return session.windowNumber()
    }
}
