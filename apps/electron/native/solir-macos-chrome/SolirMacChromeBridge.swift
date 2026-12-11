import AppKit
import Foundation
import SwiftUI

public typealias SolirIntentCCallback = @convention(c) (UnsafePointer<CChar>?, UnsafeMutableRawPointer?) -> Void
public typealias SolirReleaseCCallback = @convention(c) (UnsafeMutableRawPointer?) -> Void

final class SolirDetailContainerView: NSView {
    let backgroundExtensionView = NSBackgroundExtensionView(frame: .zero)
    let canvasBackdropView = NSView(frame: .zero)
    let clipView = NSView(frame: .zero)
    weak var hostedElectronView: NSView?
    var onDetailBoundsChange: ((CGRect, NSEdgeInsets) -> Void)?

    private var lastReportedWindowRect: CGRect = .zero
    private var lastReportedInsets = NSEdgeInsets(top: -1, left: -1, bottom: -1, right: -1)
    private var isAdjustingHostedFrame = false
    private(set) var frameFightCorrections: Int = 0

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        clipsToBounds = true

        canvasBackdropView.wantsLayer = true
        backgroundExtensionView.automaticallyPlacesContentView = false
        backgroundExtensionView.contentView = canvasBackdropView
        backgroundExtensionView.frame = bounds
        addSubview(backgroundExtensionView)

        clipView.wantsLayer = true
        clipView.clipsToBounds = true
        addSubview(clipView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func layout() {
        super.layout()
        syncHostedElectronFrame()
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        applyBackgroundTint()
    }

    func applyBackgroundTint() {
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        let color: CGColor
        if isDark {
            color = NSColor(srgbRed: 19 / 255, green: 19 / 255, blue: 20 / 255, alpha: 1.0).cgColor
        } else {
            color = NSColor(srgbRed: 247 / 255, green: 243 / 255, blue: 236 / 255, alpha: 1.0).cgColor
        }
        layer?.backgroundColor = color
        canvasBackdropView.layer?.backgroundColor = color
        clipView.layer?.backgroundColor = color
    }

    func targetClipRect() -> NSRect {
        let insets = safeAreaInsets
        let originX = max(0, insets.left)
        let originY = max(0, insets.bottom)
        let width = max(0, bounds.width - insets.left - insets.right)
        let height = max(0, bounds.height - insets.top - insets.bottom)
        return NSRect(x: originX, y: originY, width: width, height: height)
    }

    func targetHostedRect() -> NSRect {
        guard let window = self.window else {
            return targetClipRect()
        }
        let clipOriginInWin = clipView.convert(NSPoint.zero, to: nil)
        let winSize = window.frame.size
        return NSRect(
            x: -clipOriginInWin.x,
            y: -clipOriginInWin.y,
            width: winSize.width,
            height: winSize.height
        )
    }

    func syncHostedElectronFrame() {
        if !rectsRoughlyEqual(backgroundExtensionView.frame, bounds) {
            backgroundExtensionView.frame = bounds
        }

        let clipRect = targetClipRect()
        if !rectsRoughlyEqual(canvasBackdropView.frame, clipRect) {
            canvasBackdropView.frame = clipRect
        }
        if !rectsRoughlyEqual(clipView.frame, clipRect) {
            clipView.frame = clipRect
        }

        guard let electronView = hostedElectronView, !isAdjustingHostedFrame else {
            return
        }
        let target = targetHostedRect()
        isAdjustingHostedFrame = true
        if !rectsRoughlyEqual(electronView.frame, target) {
            electronView.frame = target
        }
        isAdjustingHostedFrame = false

        let insets = safeAreaInsets
        let clipInWindow = clipView.convert(clipView.bounds, to: nil)
        if !rectsRoughlyEqual(lastReportedWindowRect, clipInWindow) || !insetsRoughlyEqual(lastReportedInsets, insets) {
            lastReportedWindowRect = clipInWindow
            lastReportedInsets = insets
            onDetailBoundsChange?(clipInWindow, insets)
        }
    }

    func correctIfElectronFoughtFrame() {
        guard let electronView = hostedElectronView, !isAdjustingHostedFrame else {
            return
        }
        let target = targetHostedRect()
        if !rectsRoughlyEqual(electronView.frame, target) {
            frameFightCorrections += 1
            isAdjustingHostedFrame = true
            electronView.frame = target
            isAdjustingHostedFrame = false
        }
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

final class SolirElectronDetailViewController: NSViewController {
    let containerView = SolirDetailContainerView(frame: NSRect(x: 0, y: 0, width: 960, height: 820))

    override func loadView() {
        view = containerView
    }
}

final class SolirMacChromeSplitViewController: NSSplitViewController {
    var onSplitLayoutChanged: (() -> Void)?

    override func splitViewDidResizeSubviews(_ notification: Notification) {
        super.splitViewDidResizeSubviews(notification)
        onSplitLayoutChanged?()
    }
}

@MainActor
final class SolirMacChromeSession: NSObject, NSToolbarDelegate {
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
    private var splitVC: SolirMacChromeSplitViewController?
    private var sidebarItem: NSSplitViewItem?
    private var detailItem: NSSplitViewItem?
    private var inspectorItem: NSSplitViewItem?
    private var detailVC: SolirElectronDetailViewController?
    private var sidebarVC: NSHostingController<SolirMacChromeSidebarView>?
    private var inspectorVC: NSHostingController<SolirMacChromeInspectorView>?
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
        let dVC = SolirElectronDetailViewController()
        let iVC = NSHostingController(rootView: SolirMacChromeInspectorView(store: store))

        let sItem = NSSplitViewItem(sidebarWithViewController: sVC)
        sItem.canCollapse = true
        sItem.allowsFullHeightLayout = true
        sItem.titlebarSeparatorStyle = .none
        sItem.minimumThickness = 236
        sItem.maximumThickness = 320
        sItem.holdingPriority = NSLayoutConstraint.Priority(260)

        let dItem = NSSplitViewItem(viewController: dVC)
        dItem.canCollapse = false
        dItem.allowsFullHeightLayout = true
        dItem.automaticallyAdjustsSafeAreaInsets = true
        dItem.titlebarSeparatorStyle = .none
        dItem.minimumThickness = 460
        dItem.holdingPriority = NSLayoutConstraint.Priority(200)

        let iItem = NSSplitViewItem(inspectorWithViewController: iVC)
        iItem.canCollapse = true
        iItem.allowsFullHeightLayout = true
        iItem.titlebarSeparatorStyle = .none
        iItem.minimumThickness = 264
        iItem.maximumThickness = 340
        iItem.holdingPriority = NSLayoutConstraint.Priority(260)
        iItem.isCollapsed = true

        let split = SolirMacChromeSplitViewController()
        split.splitView.isVertical = true
        split.splitView.dividerStyle = .thin
        split.addSplitViewItem(sItem)
        split.addSplitViewItem(dItem)
        split.addSplitViewItem(iItem)
        split.view.frame = NSRect(origin: .zero, size: savedFrame.size)

        split.onSplitLayoutChanged = { [weak self] in
            self?.detailVC?.containerView.syncHostedElectronFrame()
        }

        dVC.containerView.onDetailBoundsChange = { [weak self] rect, insets in
            self?.emitDetailBounds(rect: rect, insets: insets)
        }

        window.styleMask.insert(.fullSizeContentView)
        window.title = "Solir"
        window.titleVisibility = .hidden
        window.toolbarStyle = .unified
        window.titlebarAppearsTransparent = true
        window.titlebarSeparatorStyle = .none

        window.contentViewController = split

        electronView.removeFromSuperview()
        electronView.translatesAutoresizingMaskIntoConstraints = true
        electronView.autoresizingMask = []
        dVC.containerView.clipView.addSubview(electronView)
        dVC.containerView.hostedElectronView = electronView
        dVC.containerView.applyBackgroundTint()

        let toolbar = NSToolbar(identifier: NSToolbar.Identifier("SolirElectronUnifiedToolbar"))
        toolbar.delegate = self
        toolbar.displayMode = .iconOnly
        toolbar.allowsUserCustomization = false
        toolbar.autosavesConfiguration = false
        toolbar.centeredItemIdentifiers = [moduleSwitcherItemID]
        window.toolbar = toolbar
        toolbarInstance = toolbar

        splitVC = split
        sidebarItem = sItem
        detailItem = dItem
        inspectorItem = iItem
        detailVC = dVC
        sidebarVC = sVC
        inspectorVC = iVC
        mounted = true

        window.setFrame(savedFrame, display: true)

        split.view.layoutSubtreeIfNeeded()
        if !sItem.isCollapsed {
            split.splitView.setPosition(266, ofDividerAt: 0)
        }
        split.view.layoutSubtreeIfNeeded()
        dVC.containerView.syncHostedElectronFrame()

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
        guard let split = splitVC else {
            return -1
        }
        split.toggleSidebar(nil)
        detailVC?.containerView.syncHostedElectronFrame()
        return 0
    }

    func toggleInspector() -> Int32 {
        guard let split = splitVC else {
            return -1
        }
        split.toggleInspector(nil)
        detailVC?.containerView.syncHostedElectronFrame()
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
        splitVC = nil
        sidebarItem = nil
        detailItem = nil
        inspectorItem = nil
        detailVC = nil
        sidebarVC = nil
        inspectorVC = nil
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
              let split = splitVC,
              let dVC = detailVC,
              let electronView = originalElectronContentView else {
            return "{}"
        }

        let sidebarFrame = sidebarVC?.view.convert(sidebarVC?.view.bounds ?? .zero, to: nil) ?? .zero
        let detailFrame = dVC.containerView.convert(dVC.containerView.bounds, to: nil)
        let detailClipFrame = dVC.containerView.clipView.convert(dVC.containerView.clipView.bounds, to: nil)
        let detailClipTopLeft: [String: Double] = [
            "x": Double(detailClipFrame.origin.x),
            "y": Double(window.frame.height - (detailClipFrame.origin.y + detailClipFrame.height)),
            "width": Double(detailClipFrame.size.width),
            "height": Double(detailClipFrame.size.height),
        ]
        let electronFrameInWindow = electronView.convert(electronView.bounds, to: nil)
        let inspectorFrame = inspectorVC?.view.convert(inspectorVC?.view.bounds ?? .zero, to: nil) ?? .zero
        let insets = dVC.containerView.safeAreaInsets

        let payload: [String: Any] = [
            "windowKey": windowKey,
            "windowNumber": window.windowNumber,
            "windowFrame": rectDict(window.frame),
            "sidebarCollapsed": sidebarItem?.isCollapsed ?? false,
            "inspectorCollapsed": inspectorItem?.isCollapsed ?? true,
            "automaticallyAdjustsSafeAreaInsets": detailItem?.automaticallyAdjustsSafeAreaInsets ?? false,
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
            "frameFightCorrections": dVC.containerView.frameFightCorrections,
            "toolbarStyle": window.toolbarStyle.rawValue,
            "toolbarVisible": window.toolbar?.isVisible ?? false,
            "splitItemCount": split.splitViewItems.count,
        ]

        guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
              let json = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return json
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            .toggleSidebar,
            .sidebarTrackingSeparator,
            .flexibleSpace,
            moduleSwitcherItemID,
            newChatItemID,
            cycleLayoutItemID,
            .toggleInspector,
            inspectorToggleItemID,
        ]
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        [
            .toggleSidebar,
            .sidebarTrackingSeparator,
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
        splitVC?.toggleInspector(sender)
        detailVC?.containerView.syncHostedElectronFrame()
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
        if previous.sidebarOpenDesktop != current.sidebarOpenDesktop, let sItem = sidebarItem {
            let shouldCollapse = !current.sidebarOpenDesktop
            if sItem.isCollapsed != shouldCollapse {
                sItem.isCollapsed = shouldCollapse
            }
        }
        syncToolbarItems()
        detailVC?.containerView.syncHostedElectronFrame()
    }

    private func applyAppearance(scheme: SolirChromeColorScheme) {
        guard let window = targetWindow else {
            return
        }
        window.appearance = scheme.appearanceName.flatMap(NSAppearance.init(named:))
        detailVC?.containerView.applyBackgroundTint()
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
                self?.detailVC?.containerView.correctIfElectronFoughtFrame()
            }
        }
        observers.append(frameTok)

        let resizeTok = nc.addObserver(
            forName: NSWindow.didResizeNotification,
            object: window,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.detailVC?.containerView.syncHostedElectronFrame()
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
