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
    private let floatingInset: CGFloat = 10
    private let detailGutter: CGFloat = 10
    private let floatingCornerRadius: CGFloat = 18
    private let minTopBarInset: CGFloat = 58
    private let minSidebarWidth: CGFloat = 236
    private let maxSidebarWidth: CGFloat = 320
    private let minInspectorWidth: CGFloat = 264
    private let maxInspectorWidth: CGFloat = 360
    private let resizeHandleThickness: CGFloat = 8

    let glassSidebarView = NSGlassEffectView(frame: .zero)
    let glassInspectorView = NSGlassEffectView(frame: .zero)
    let sidebarResizeHandle = SolirGlassResizeHandleView(frame: .zero)
    let inspectorResizeHandle = SolirGlassResizeHandleView(frame: .zero)

    weak var hostedElectronView: NSView?
    var onDetailBoundsChange: ((CGRect, NSEdgeInsets) -> Void)?

    private(set) var sidebarCollapsed = false
    private(set) var inspectorCollapsed = true
    private(set) var sidebarWidth: CGFloat = 262
    private(set) var inspectorWidth: CGFloat = 296
    private(set) var frameFightCorrections: Int = 0

    private var lastReportedWindowRect: CGRect = .zero
    private var lastReportedInsets = NSEdgeInsets(top: -1, left: -1, bottom: -1, right: -1)
    private var isAdjustingHostedFrame = false

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        clipsToBounds = true

        glassSidebarView.style = .regular
        glassSidebarView.cornerRadius = floatingCornerRadius
        glassSidebarView.wantsLayer = true
        addSubview(glassSidebarView)

        sidebarResizeHandle.onDragDelta = { [weak self] delta in
            self?.adjustSidebarWidth(by: delta)
        }
        addSubview(sidebarResizeHandle)

        glassInspectorView.style = .regular
        glassInspectorView.cornerRadius = floatingCornerRadius
        glassInspectorView.wantsLayer = true
        glassInspectorView.isHidden = true
        glassInspectorView.alphaValue = 0
        addSubview(glassInspectorView)

        inspectorResizeHandle.isHidden = true
        inspectorResizeHandle.onDragDelta = { [weak self] delta in
            self?.adjustInspectorWidth(by: -delta)
        }
        addSubview(inspectorResizeHandle)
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
        addSubview(electronView, positioned: .below, relativeTo: glassSidebarView)
        hostedElectronView = electronView
        applyAppearanceStyle()
        syncLayout(animated: false)
    }

    func setSidebarContentView(_ content: NSView) {
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.clear.cgColor
        glassSidebarView.contentView = content
    }

    func setInspectorContentView(_ content: NSView) {
        content.wantsLayer = true
        content.layer?.backgroundColor = NSColor.clear.cgColor
        glassInspectorView.contentView = content
    }

    func setSidebarCollapsed(_ collapsed: Bool, animated: Bool) {
        guard sidebarCollapsed != collapsed else {
            return
        }
        sidebarCollapsed = collapsed
        syncLayout(animated: animated)
    }

    func setInspectorCollapsed(_ collapsed: Bool, animated: Bool) {
        guard inspectorCollapsed != collapsed else {
            return
        }
        inspectorCollapsed = collapsed
        syncLayout(animated: animated)
    }

    func applyAppearanceStyle() {
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let canvasColor: CGColor
        if isDark {
            canvasColor = NSColor(srgbRed: 19 / 255, green: 19 / 255, blue: 20 / 255, alpha: 1.0).cgColor
        } else {
            canvasColor = NSColor(srgbRed: 247 / 255, green: 243 / 255, blue: 236 / 255, alpha: 1.0).cgColor
        }
        layer?.backgroundColor = canvasColor

        glassSidebarView.shadow = makeFloatingShadow(isDark: isDark)
        glassInspectorView.shadow = makeFloatingShadow(isDark: isDark)
    }

    func computedDetailInsets() -> NSEdgeInsets {
        let topInset = max(minTopBarInset, safeAreaInsets.top)
        let leftInset: CGFloat
        if sidebarCollapsed {
            leftInset = 0
        } else {
            leftInset = floatingInset + sidebarWidth + detailGutter
        }
        let rightInset: CGFloat
        if inspectorCollapsed {
            rightInset = 0
        } else {
            rightInset = floatingInset + inspectorWidth + detailGutter
        }
        return NSEdgeInsets(top: topInset, left: leftInset, bottom: 0, right: rightInset)
    }

    func targetDetailRect() -> NSRect {
        let insets = computedDetailInsets()
        let width = max(0, bounds.width - insets.left - insets.right)
        let height = max(0, bounds.height - insets.top - insets.bottom)
        return NSRect(x: insets.left, y: insets.bottom, width: width, height: height)
    }

    func syncLayout(animated: Bool) {
        let topBarInset = max(minTopBarInset, safeAreaInsets.top)
        let sidebarTarget = targetSidebarFrame()
        let inspectorTarget = targetInspectorFrame(topBarInset: topBarInset)

        let sidebarAlpha: CGFloat
        if sidebarCollapsed {
            sidebarAlpha = 0
        } else {
            sidebarAlpha = 1
        }
        let inspectorAlpha: CGFloat
        if inspectorCollapsed {
            inspectorAlpha = 0
        } else {
            inspectorAlpha = 1
        }

        if !sidebarCollapsed {
            glassSidebarView.isHidden = false
        }
        if !inspectorCollapsed {
            glassInspectorView.isHidden = false
        }

        if animated {
            NSAnimationContext.runAnimationGroup(
                { context in
                    context.duration = 0.22
                    context.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                    glassSidebarView.animator().frame = sidebarTarget
                    glassSidebarView.animator().alphaValue = sidebarAlpha
                    glassInspectorView.animator().frame = inspectorTarget
                    glassInspectorView.animator().alphaValue = inspectorAlpha
                },
                completionHandler: { [weak self] in
                    MainActor.assumeIsolated {
                        guard let self else {
                            return
                        }
                        if self.sidebarCollapsed {
                            self.glassSidebarView.isHidden = true
                        }
                        if self.inspectorCollapsed {
                            self.glassInspectorView.isHidden = true
                        }
                    }
                }
            )
        } else {
            if !rectsRoughlyEqual(glassSidebarView.frame, sidebarTarget) {
                glassSidebarView.frame = sidebarTarget
            }
            glassSidebarView.alphaValue = sidebarAlpha
            glassSidebarView.isHidden = sidebarCollapsed

            if !rectsRoughlyEqual(glassInspectorView.frame, inspectorTarget) {
                glassInspectorView.frame = inspectorTarget
            }
            glassInspectorView.alphaValue = inspectorAlpha
            glassInspectorView.isHidden = inspectorCollapsed
        }

        sidebarResizeHandle.isHidden = sidebarCollapsed
        sidebarResizeHandle.frame = NSRect(
            x: floatingInset + sidebarWidth - resizeHandleThickness / 2,
            y: floatingInset + floatingCornerRadius,
            width: resizeHandleThickness,
            height: max(0, bounds.height - (floatingInset + floatingCornerRadius) * 2)
        )

        inspectorResizeHandle.isHidden = inspectorCollapsed
        inspectorResizeHandle.frame = NSRect(
            x: bounds.width - inspectorWidth - floatingInset - resizeHandleThickness / 2,
            y: floatingInset + floatingCornerRadius,
            width: resizeHandleThickness,
            height: max(0, bounds.height - topBarInset - floatingInset - floatingCornerRadius * 2)
        )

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

    private func targetSidebarFrame() -> NSRect {
        let height = max(0, bounds.height - floatingInset * 2)
        if sidebarCollapsed {
            return NSRect(x: -(sidebarWidth + floatingInset), y: floatingInset, width: sidebarWidth, height: height)
        }
        return NSRect(x: floatingInset, y: floatingInset, width: sidebarWidth, height: height)
    }

    private func targetInspectorFrame(topBarInset: CGFloat) -> NSRect {
        let height = max(0, bounds.height - topBarInset - floatingInset)
        if inspectorCollapsed {
            return NSRect(x: bounds.width + floatingInset, y: floatingInset, width: inspectorWidth, height: height)
        }
        return NSRect(
            x: bounds.width - inspectorWidth - floatingInset,
            y: floatingInset,
            width: inspectorWidth,
            height: height
        )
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

    private func adjustInspectorWidth(by delta: CGFloat) {
        let maxAllowed = min(maxInspectorWidth, max(minInspectorWidth, bounds.width * 0.42))
        let clamped = min(max(inspectorWidth + delta, minInspectorWidth), maxAllowed)
        guard abs(clamped - inspectorWidth) >= 0.5 else {
            return
        }
        inspectorWidth = clamped
        syncLayout(animated: false)
    }

    private func makeFloatingShadow(isDark: Bool) -> NSShadow {
        let shadow = NSShadow()
        if isDark {
            shadow.shadowColor = NSColor.black.withAlphaComponent(0.42)
            shadow.shadowBlurRadius = 24
            shadow.shadowOffset = NSSize(width: 0, height: -6)
            return shadow
        }
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.14)
        shadow.shadowBlurRadius = 20
        shadow.shadowOffset = NSSize(width: 0, height: -4)
        return shadow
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
final class SolirMacChromeSession: NSObject, NSToolbarDelegate {
    private let sidebarToggleItemID = NSToolbarItem.Identifier("solir.chrome.sidebarToggle")
    private let moduleSwitcherItemID = NSToolbarItem.Identifier("solir.chrome.moduleSwitcher")
    private let newChatItemID = NSToolbarItem.Identifier("solir.chrome.newChat")
    private let cycleLayoutItemID = NSToolbarItem.Identifier("solir.chrome.cycleLayout")
    private let inspectorToggleItemID = NSToolbarItem.Identifier("solir.chrome.inspectorToggle")
    private let moduleOrder = ["chat", "automation", "employees", "market"]
    private let moduleKeys: [SolirTextKey] = [.navChat, .navAutomation, .navEmployees, .navMarket]

    let windowKey: Int64
    let windowIdentifier: ObjectIdentifier
    let store = SolirMacChromeStore()

    private weak var targetWindow: NSWindow?
    private var originalElectronContentView: NSView?
    private var originalStyleMask: NSWindow.StyleMask = []
    private var chromeVC: SolirFloatingChromeViewController?
    private var sidebarVC: NSHostingController<SolirMacChromeSidebarView>?
    private var inspectorVC: NSHostingController<SolirMacChromeInspectorView>?
    private var sidebarToolbarItem: NSToolbarItem?
    private var moduleControl: NSSegmentedControl?
    private var newChatToolbarItem: NSToolbarItem?
    private var cycleLayoutToolbarItem: NSToolbarItem?
    private var inspectorToolbarItem: NSToolbarItem?
    private var toolbarInstance: NSToolbar?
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
    }

    func mount() {
        guard !mounted, let window = targetWindow, let electronView = originalElectronContentView else {
            return
        }

        let savedFrame = window.frame
        let sVC = NSHostingController(rootView: SolirMacChromeSidebarView(store: store))
        let iVC = NSHostingController(rootView: SolirMacChromeInspectorView(store: store))
        let hostVC = SolirFloatingChromeViewController()
        hostVC.addChild(sVC)
        hostVC.addChild(iVC)
        hostVC.rootView.setSidebarContentView(sVC.view)
        hostVC.rootView.setInspectorContentView(iVC.view)
        hostVC.view.frame = NSRect(origin: .zero, size: savedFrame.size)

        hostVC.rootView.onDetailBoundsChange = { [weak self] rect, insets in
            self?.emitDetailBounds(rect: rect, insets: insets)
        }

        window.styleMask.insert(.fullSizeContentView)
        window.title = "Solir"
        window.titleVisibility = .hidden
        window.toolbarStyle = .unified
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none

        window.contentViewController = hostVC
        hostVC.rootView.attachElectronView(electronView)

        let toolbar = NSToolbar(identifier: NSToolbar.Identifier("SolirElectronUnifiedToolbar"))
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        toolbar.autosavesConfiguration = false
        toolbar.centeredItemIdentifiers = [moduleSwitcherItemID]
        window.toolbar = toolbar
        toolbarInstance = toolbar

        chromeVC = hostVC
        sidebarVC = sVC
        inspectorVC = iVC
        mounted = true

        window.setFrame(savedFrame, display: true)
        hostVC.view.layoutSubtreeIfNeeded()
        hostVC.rootView.syncLayout(animated: false)

        installObservers(window: window, electronView: electronView)
        syncToolbarItems()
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
        root.setSidebarCollapsed(!root.sidebarCollapsed, animated: true)
        syncSidebarToggleItem()
        return 0
    }

    func toggleInspector() -> Int32 {
        guard let root = chromeVC?.rootView else {
            return -1
        }
        root.setInspectorCollapsed(!root.inspectorCollapsed, animated: true)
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
            window.toolbar = nil
            window.contentViewController = nil
            window.contentView = electronView
            electronView.frame = window.contentLayoutRect
            window.styleMask = originalStyleMask
            window.setFrame(savedFrame, display: false)
        }

        mounted = false
        chromeVC = nil
        sidebarVC = nil
        inspectorVC = nil
        sidebarToolbarItem = nil
        moduleControl = nil
        newChatToolbarItem = nil
        cycleLayoutToolbarItem = nil
        inspectorToolbarItem = nil
        toolbarInstance = nil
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
        let detailFrame = root.convert(root.targetDetailRect(), to: nil)
        let detailClipTopLeft: [String: Double] = [
            "x": Double(detailFrame.origin.x),
            "y": Double(window.frame.height - (detailFrame.origin.y + detailFrame.height)),
            "width": Double(detailFrame.size.width),
            "height": Double(detailFrame.size.height),
        ]
        let electronFrameInWindow = electronView.convert(electronView.bounds, to: nil)
        let inspectorFrame = root.glassInspectorView.convert(root.glassInspectorView.bounds, to: nil)
        let insets = root.computedDetailInsets()

        let payload: [String: Any] = [
            "windowKey": windowKey,
            "windowNumber": window.windowNumber,
            "windowFrame": rectDict(window.frame),
            "floatingLiquidGlass": true,
            "sidebarCornerRadius": Double(root.glassSidebarView.cornerRadius),
            "inspectorCornerRadius": Double(root.glassInspectorView.cornerRadius),
            "sidebarCollapsed": root.sidebarCollapsed,
            "inspectorCollapsed": root.inspectorCollapsed,
            "sidebarFrameInWindow": rectDict(sidebarFrame),
            "detailFrameInWindow": rectDict(detailFrame),
            "detailClipTopLeft": detailClipTopLeft,
            "detailSafeAreaInsets": [
                "top": Double(insets.top),
                "left": Double(insets.left),
                "bottom": Double(insets.bottom),
                "right": Double(insets.right),
            ],
            "electronFrameInWindow": rectDict(electronFrameInWindow),
            "inspectorFrameInWindow": rectDict(inspectorFrame),
            "frameFightCorrections": root.frameFightCorrections,
            "toolbarStyle": window.toolbarStyle.rawValue,
            "toolbarVisible": window.toolbar?.isVisible ?? false,
        ]

        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            sidebarToggleItemID,
            .flexibleSpace,
            moduleSwitcherItemID,
            newChatItemID,
            cycleLayoutItemID,
            inspectorToggleItemID,
        ]
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            sidebarToggleItemID,
            .flexibleSpace,
            moduleSwitcherItemID,
            .flexibleSpace,
            newChatItemID,
            cycleLayoutItemID,
            inspectorToggleItemID,
        ]
    }

    func toolbar(
        _ toolbar: NSToolbar,
        itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
        willBeInsertedIntoToolbar flag: Bool
    ) -> NSToolbarItem? {
        if itemIdentifier == sidebarToggleItemID {
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            item.isNavigational = true
            item.isBordered = true
            item.target = self
            item.action = #selector(handleSidebarToggleToolbar(_:))
            sidebarToolbarItem = item
            syncSidebarToggleItem()
            return item
        }

        if itemIdentifier == moduleSwitcherItemID {
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            let labels = moduleKeys.map { store.strings.text($0) }
            let seg = NSSegmentedControl(
                labels: labels,
                trackingMode: .selectOne,
                target: self,
                action: #selector(handleModuleSegmentChanged(_:))
            )
            seg.segmentStyle = .automatic
            seg.selectedSegment = selectedModuleIndex()
            moduleControl = seg
            item.view = seg
            item.label = store.strings.text(.navChat)
            return item
        }

        if itemIdentifier == newChatItemID {
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            let title = store.strings.text(.sidebarNewChat)
            item.label = title
            item.toolTip = title
            item.image = NSImage(systemSymbolName: "square.and.pencil", accessibilityDescription: title)
            item.isBordered = true
            item.target = self
            item.action = #selector(handleNewChatToolbar(_:))
            newChatToolbarItem = item
            return item
        }

        if itemIdentifier == cycleLayoutItemID {
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            item.isBordered = true
            item.target = self
            item.action = #selector(handleCycleLayoutToolbar(_:))
            cycleLayoutToolbarItem = item
            syncCycleLayoutItem()
            return item
        }

        if itemIdentifier == inspectorToggleItemID {
            let item = NSToolbarItem(itemIdentifier: itemIdentifier)
            let title = store.strings.text(.toolbarInspectorToggle)
            item.label = title
            item.toolTip = title
            item.image = NSImage(systemSymbolName: "sidebar.right", accessibilityDescription: title)
            item.isBordered = true
            item.target = self
            item.action = #selector(handleInspectorToggleToolbar(_:))
            inspectorToolbarItem = item
            return item
        }

        return nil
    }

    @objc private func handleSidebarToggleToolbar(_ sender: Any?) {
        _ = toggleSidebar()
    }

    @objc private func handleModuleSegmentChanged(_ sender: NSSegmentedControl) {
        let idx = sender.selectedSegment
        guard idx >= 0 && idx < moduleOrder.count else {
            return
        }
        let nextTab = moduleOrder[idx]
        store.projection.activeTab = nextTab
        store.dispatchIntent(["kind": "nav.setTab", "tab": nextTab])
    }

    @objc private func handleNewChatToolbar(_ sender: Any?) {
        store.dispatchIntent([
            "kind": "session.create",
            "title": store.strings.text(.sidebarNewChat),
        ])
    }

    @objc private func handleCycleLayoutToolbar(_ sender: Any?) {
        store.dispatchIntent(["kind": "workspace.cycleLayoutMode"])
    }

    @objc private func handleInspectorToggleToolbar(_ sender: Any?) {
        _ = toggleInspector()
    }

    private func selectedModuleIndex() -> Int {
        if let idx = moduleOrder.firstIndex(of: store.projection.activeTab) {
            return idx
        }
        return 0
    }

    private func layoutIconName() -> String {
        switch store.projection.workspaceLayoutMode {
        case "split":
            return "rectangle.split.2x1"
        case "full":
            return "rectangle.3.group"
        default:
            return "rectangle"
        }
    }

    private func layoutLabel() -> String {
        switch store.projection.workspaceLayoutMode {
        case "split":
            return store.strings.text(.toolbarLayoutSplit)
        case "full":
            return store.strings.text(.toolbarLayoutFull)
        default:
            return store.strings.text(.toolbarLayoutChat)
        }
    }

    private func syncSidebarToggleItem() {
        guard let item = sidebarToolbarItem else {
            return
        }
        let collapsed = chromeVC?.rootView.sidebarCollapsed ?? false
        let titleKey: SolirTextKey
        if collapsed {
            titleKey = .toolbarExpandSidebar
        } else {
            titleKey = .toolbarCollapseSidebar
        }
        let title = store.strings.text(titleKey)
        item.label = store.strings.text(.toolbarToggleSidebar)
        item.toolTip = title
        item.image = NSImage(systemSymbolName: "sidebar.leading", accessibilityDescription: title)
    }

    private func syncCycleLayoutItem() {
        guard let item = cycleLayoutToolbarItem else {
            return
        }
        let modeText = layoutLabel()
        item.label = modeText
        item.toolTip = "\(modeText) · \(store.strings.text(.toolbarCycleLayout))"
        item.image = NSImage(systemSymbolName: layoutIconName(), accessibilityDescription: modeText)
    }

    private func syncToolbarItems() {
        syncSidebarToggleItem()
        if let seg = moduleControl {
            for (idx, key) in moduleKeys.enumerated() {
                seg.setLabel(store.strings.text(key), forSegment: idx)
            }
            seg.selectedSegment = selectedModuleIndex()
        }
        if let newItem = newChatToolbarItem {
            let title = store.strings.text(.sidebarNewChat)
            newItem.label = title
            newItem.toolTip = title
        }
        syncCycleLayoutItem()
        if let inspItem = inspectorToolbarItem {
            let title = store.strings.text(.toolbarInspectorToggle)
            inspItem.label = title
            inspItem.toolTip = title
        }
    }

    private func syncFromProjection(previous: SolirChromeProjection, current: SolirChromeProjection) {
        if previous.themePreference != current.themePreference {
            applyAppearance(scheme: current.themePreference)
        }
        if previous.sidebarOpenDesktop != current.sidebarOpenDesktop, let root = chromeVC?.rootView {
            let shouldCollapse = !current.sidebarOpenDesktop
            if root.sidebarCollapsed != shouldCollapse {
                root.setSidebarCollapsed(shouldCollapse, animated: true)
            }
        }
        syncToolbarItems()
        chromeVC?.rootView.syncLayout(animated: false)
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

        let resizeTok = nc.addObserver(
            forName: NSWindow.didResizeNotification,
            object: window,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.chromeVC?.rootView.syncLayout(animated: false)
            }
        }
        observers.append(resizeTok)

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
