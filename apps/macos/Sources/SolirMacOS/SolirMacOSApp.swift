import AppKit
import SwiftUI

final class SolirMacOSAppDelegate: NSObject, NSApplicationDelegate {
    let sidecar = SolirdSidecarManager()

    func applicationDidFinishLaunching(_ notification: Notification) {
        let initialDark = NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
        NSApp.applicationIconImage = BrandIconRenderer.appIconImage(isDark: initialDark)
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        sidecar.stop()
    }
}

@main
struct SolirMacOSApp: App {
    @NSApplicationDelegateAdaptor(SolirMacOSAppDelegate.self) private var delegate
    @State private var registry = SolirNativeComponentRegistry()
    @State private var windowMaximize = SolirWindowMaximizeController.shared
    @State private var sidebarCollapsed = false

    private var maximizeMenuTitle: String {
        if windowMaximize.isMaximized {
            return registry.i18n.t(.toolbarRestoreWindow)
        }
        return registry.i18n.t(.toolbarMaximizeWindow)
    }

    private var sidebarMenuTitle: String {
        if sidebarCollapsed {
            return registry.i18n.t(.toolbarToggleSidebar)
        }
        return registry.i18n.t(.toolbarCollapseSidebar)
    }

    var body: some Scene {
        WindowGroup("Solir") {
            SolirMacOSShellView(
                sidecar: delegate.sidecar,
                registry: registry,
                sidebarCollapsed: $sidebarCollapsed
            )
            .frame(minWidth: 520, minHeight: 560)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1380, height: 880)
        .commands {
            CommandMenu("Solir") {
                Button(registry.i18n.t(.toolbarQuickCommand)) {
                    registry.dispatchIntent(["kind": "ui.setSpotlight", "open": true])
                }
                .keyboardShortcut("k", modifiers: .command)

                Button(sidebarMenuTitle) {
                    toggleSidebarVisibility()
                }
                .keyboardShortcut("b", modifiers: .command)

                Button(registry.i18n.t(.toolbarCycleLayout)) {
                    registry.dispatchIntent(["kind": "workspace.cycleLayoutMode"])
                }
                .keyboardShortcut("b", modifiers: [.command, .shift])

                Button(registry.i18n.t(.toolbarReopenTab)) {
                    registry.dispatchIntent(["kind": "workspaceTab.undoClose"])
                }
                .keyboardShortcut("t", modifiers: [.command, .shift])

                Button(registry.i18n.t(.toolbarToggleTerminal)) {
                    toggleTerminalWorkbench()
                }
                .keyboardShortcut("j", modifiers: .command)

                Button(registry.i18n.t(.toolbarSideChat)) {
                    registry.dispatchIntent(["kind": "ui.toggleSideChat"])
                }
                .keyboardShortcut("s", modifiers: [.command, .option])

                Button(registry.i18n.t(.toolbarInspectorToggle)) {
                    registry.dispatchIntent(["kind": "ui.toggleWorkbench"])
                }
                .help(registry.i18n.t(.toolbarWorkbenchTooltip))

                Menu(registry.i18n.t(.adeDestinationsSection)) {
                    Button(registry.i18n.t(.adeDestHome)) {
                        registry.dispatchIntent(["kind": "ade.selectDestination", "destination": "home"])
                    }
                    Button(registry.i18n.t(.adeDestReview)) {
                        registry.dispatchIntent(["kind": "ade.selectDestination", "destination": "review"])
                    }
                    Button(registry.i18n.t(.adeDestAgents)) {
                        registry.dispatchIntent(["kind": "ade.selectDestination", "destination": "agents"])
                    }
                    Button(registry.i18n.t(.adeDestSkills)) {
                        registry.dispatchIntent(["kind": "ade.selectDestination", "destination": "skills"])
                    }
                    Button(registry.i18n.t(.adeDestMcp)) {
                        registry.dispatchIntent(["kind": "ade.selectDestination", "destination": "mcp"])
                    }
                    Button(registry.i18n.t(.sidebarSettings)) {
                        registry.dispatchIntent(["kind": "ade.selectDestination", "destination": "settings"])
                    }
                }

                Divider()

                Button(registry.i18n.t(.adeModeChat)) {
                    registry.dispatchIntent(["kind": "ade.setMode", "mode": "chat"])
                }
                .keyboardShortcut("1", modifiers: .control)

                Button(registry.i18n.t(.adeModeCode)) {
                    registry.dispatchIntent(["kind": "ade.setMode", "mode": "code"])
                }
                .keyboardShortcut("2", modifiers: .control)

                Divider()

                Button(maximizeMenuTitle) {
                    windowMaximize.toggleMaximize()
                }

                Button(registry.i18n.t(.toolbarSwitchToLight)) {
                    registry.applyNativeAppearance(for: .light)
                    registry.dispatchIntent(["kind": "ui.setTheme", "preference": SolirColorScheme.light.rawValue])
                }

                Button(registry.i18n.t(.toolbarSwitchToDark)) {
                    registry.applyNativeAppearance(for: .dark)
                    registry.dispatchIntent(["kind": "ui.setTheme", "preference": SolirColorScheme.dark.rawValue])
                }
            }
        }
    }

    private func toggleSidebarVisibility() {
        withAnimation(.spring(response: 0.24, dampingFraction: 0.88)) {
            sidebarCollapsed.toggle()
        }
    }

    private func toggleTerminalWorkbench() {
        if registry.projection.activeTab != "chat" {
            registry.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        if registry.projection.workbenchOpen && registry.projection.workbenchTab == "terminal" {
            registry.dispatchIntent(["kind": "ui.toggleWorkbench"])
            return
        }
        registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": "terminal"])
    }
}

struct SolirMacOSShellView: View {
    let sidecar: SolirdSidecarManager
    @Bindable var registry: SolirNativeComponentRegistry
    @Binding var sidebarCollapsed: Bool
    @State private var searchText = ""
    @State private var composerHeight: CGFloat = 112
    @State private var customWorkbenchWidth: CGFloat? = nil
    @State private var dragStartWorkbenchWidth: CGFloat? = nil
    @State private var workbenchTabStore = SolirWorkbenchTabStore()
    @State private var showWorkbenchQuickMenu = false
    @Environment(\.colorScheme) private var colorScheme

    private var isDarkNow: Bool {
        switch registry.projection.themePreference {
        case .dark:
            return true
        case .light:
            return false
        case .system:
            return colorScheme == .dark
        }
    }

    private var canvasBg: Color {
        if isDarkNow {
            return Color(red: 19 / 255, green: 19 / 255, blue: 20 / 255)
        }
        return Color(red: 247 / 255, green: 243 / 255, blue: 236 / 255)
    }

    private var pendingApprovals: [SolirApprovalProjection] {
        registry.projection.approvals.filter { $0.status == "pending" }
    }

    private var activeApproval: SolirApprovalProjection? {
        guard let id = registry.projection.activeApprovalModalId else { return nil }
        return registry.projection.approvals.first { $0.id == id }
    }

    private var showRightWorkbench: Bool {
        registry.projection.activeTab == "chat"
            && (registry.projection.workbenchOpen || registry.projection.sideChatOpen)
    }

    private var isFullLayoutMode: Bool {
        registry.projection.workspaceLayoutMode == "full"
    }

    private var resolvedWorkspaceCwd: String {
        let activeDir = registry.projection.projects
            .first { $0.id == registry.projection.activeProjectId }?.dir
            ?? registry.projection.projects.first?.dir
        return SolirPTYProcess.resolveValidDirectory(activeDir)
    }

    private var approvalSheetBinding: Binding<Bool> {
        Binding(
            get: { activeApproval != nil },
            set: { open in
                if !open {
                    registry.dispatchIntent(["kind": "approval.openModal", "approvalId": NSNull()])
                }
            }
        )
    }

    private func toggleQuickMenu() {
        withAnimation(.spring(response: 0.22, dampingFraction: 0.88)) {
            showWorkbenchQuickMenu.toggle()
        }
    }

    private func ensureWorkbenchVisible(webTab: String? = nil) {
        if registry.projection.activeTab != "chat" {
            registry.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        let targetTab = webTab ?? registry.projection.workbenchTab
        registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": targetTab])
    }

    private func resolvedLeadingInset(sidebarVisible: Bool) -> CGFloat {
        if sidebarVisible {
            return 266
        }
        return 0
    }

    private func resolvedTrailingInset(workbenchVisible: Bool, workbenchWidth: CGFloat) -> CGFloat {
        if workbenchVisible {
            return workbenchWidth
        }
        return 0
    }

    private func resolvedBottomInset(composerVisible: Bool) -> CGFloat {
        if composerVisible {
            return composerHeight + 20
        }
        return 0
    }

    private func canvasZIndex(modalActive: Bool) -> Double {
        if modalActive {
            return 20
        }
        return 1
    }

    var body: some View {
        GeometryReader { geo in
            let isCompact = geo.size.width < 768
            let isWide = geo.size.width >= 1180
            let sidebarVisible = !sidebarCollapsed && !isCompact
            let workbenchVisible = showRightWorkbench && isWide && !isFullLayoutMode
            let composerVisible = registry.projection.activeTab == "chat" && !isFullLayoutMode
            let leadingSafeInset = resolvedLeadingInset(sidebarVisible: sidebarVisible)
            let minWorkbenchWidth: CGFloat = 340
            let maxWorkbenchWidth = max(420, min(geo.size.width * 0.56, geo.size.width - leadingSafeInset - 440))
            let defaultWorkbenchWidth = min(max(420, geo.size.width * 0.38), 780)
            let workbenchWidth = min(max(customWorkbenchWidth ?? defaultWorkbenchWidth, minWorkbenchWidth), maxWorkbenchWidth)
            let trailingSafeInset = resolvedTrailingInset(workbenchVisible: workbenchVisible, workbenchWidth: workbenchWidth)
            let bottomSafeInset = resolvedBottomInset(composerVisible: composerVisible)
            let modalActive = registry.projection.hasWebModalOpen

            ZStack(alignment: .topLeading) {
                canvasBg
                    .ignoresSafeArea()
                    .zIndex(0)

                SolirDetailWebCanvas(sidecar: sidecar, registry: registry)
                    .ignoresSafeArea(.container, edges: [.top, .bottom])
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .zIndex(canvasZIndex(modalActive: modalActive))

                SolirTopFloatingHeaderBar(
                    registry: registry,
                    sidebarCollapsed: $sidebarCollapsed,
                    isCompact: isCompact,
                    pendingApprovalCount: pendingApprovals.count,
                    isQuickMenuOpen: showWorkbenchQuickMenu,
                    onToggleQuickMenu: {
                        toggleQuickMenu()
                    },
                    onWorkbenchClicked: {
                        if registry.projection.sideChatOpen {
                            registry.dispatchIntent(["kind": "ui.toggleSideChat"])
                        } else {
                            registry.dispatchIntent(["kind": "ui.toggleWorkbench"])
                        }
                    }
                )
                .padding(.leading, leadingSafeInset)
                .padding(.trailing, trailingSafeInset)
                .allowsHitTesting(!modalActive)
                .zIndex(2)

                if showWorkbenchQuickMenu && registry.projection.activeTab == "chat" && !modalActive {
                    HStack(spacing: 0) {
                        Spacer(minLength: 0)
                        SolirWorkbenchQuickMenu(
                            registry: registry,
                            tabStore: workbenchTabStore,
                            pendingApprovalCount: pendingApprovals.count,
                            onSelectReview: {
                                _ = workbenchTabStore.openSingletonTab(.diff)
                                ensureWorkbenchVisible(webTab: "diff")
                            },
                            onSelectThread: { threadId in
                                _ = workbenchTabStore.openSingletonTab(.thread(threadId))
                                ensureWorkbenchVisible()
                            },
                            onSelectSessionMcp: {
                                _ = workbenchTabStore.openSingletonTab(.sessionMcp)
                                ensureWorkbenchVisible()
                            },
                            onSelectApprovals: {
                                _ = workbenchTabStore.openSingletonTab(.approvals)
                                ensureWorkbenchVisible(webTab: "tasks")
                            },
                            onSelectFiles: {
                                _ = workbenchTabStore.openSingletonTab(.files)
                                ensureWorkbenchVisible(webTab: "files")
                            },
                            onSelectTerminal: {
                                if let existing = workbenchTabStore.tabs.first(where: {
                                    if case .terminal = $0.kind { return true }
                                    return false
                                }) {
                                    workbenchTabStore.selectTab(existing.id)
                                } else {
                                    _ = workbenchTabStore.openTerminalTab(cwd: resolvedWorkspaceCwd)
                                }
                                ensureWorkbenchVisible()
                            },
                            onSelectBrowser: {
                                if let existing = workbenchTabStore.tabs.first(where: {
                                    if case .browser = $0.kind { return true }
                                    return false
                                }) {
                                    workbenchTabStore.selectTab(existing.id)
                                } else {
                                    _ = workbenchTabStore.openBrowserTab()
                                }
                                ensureWorkbenchVisible()
                            },
                            onSelectSideChat: {
                                _ = workbenchTabStore.openSingletonTab(.sideChat)
                                if !registry.projection.sideChatOpen {
                                    registry.dispatchIntent(["kind": "ui.toggleSideChat"])
                                }
                            },
                            onSelectPlugins: {
                                registry.dispatchIntent(["kind": "nav.setTab", "tab": "market"])
                            }
                        )
                    }
                    .padding(.top, 52)
                    .padding(.trailing, trailingSafeInset + 14)
                    .transition(.opacity.combined(with: .scale(scale: 0.96, anchor: .topTrailing)))
                    .zIndex(8)
                }

                if sidebarVisible {
                    SolirNativeSidebarView(
                        registry: registry,
                        searchText: $searchText,
                        onCollapse: {
                            withAnimation(.spring(response: 0.24, dampingFraction: 0.88)) {
                                sidebarCollapsed = true
                            }
                        }
                    )
                    .allowsHitTesting(!modalActive)
                    .transition(.move(edge: .leading).combined(with: .opacity))
                    .zIndex(3)
                }

                if workbenchVisible {
                    HStack(spacing: 0) {
                        Spacer(minLength: 0)
                        SolirDockedWorkbenchPane(
                            registry: registry,
                            tabStore: workbenchTabStore,
                            width: workbenchWidth,
                            composerHeight: composerHeight,
                            isResizing: dragStartWorkbenchWidth != nil,
                            onResizeChanged: { delta in
                                if dragStartWorkbenchWidth == nil {
                                    dragStartWorkbenchWidth = workbenchWidth
                                }
                                let base = dragStartWorkbenchWidth ?? workbenchWidth
                                customWorkbenchWidth = min(max(base - delta, minWorkbenchWidth), maxWorkbenchWidth)
                            },
                            onResizeEnded: {
                                dragStartWorkbenchWidth = nil
                            },
                            onResetWidth: {
                                customWorkbenchWidth = nil
                            }
                        )
                    }
                    .ignoresSafeArea(.container, edges: [.top, .bottom])
                    .allowsHitTesting(!modalActive)
                    .transition(.move(edge: .trailing))
                    .zIndex(4)
                }

                if composerVisible {
                    SolirNativeComposerDock(
                        registry: registry,
                        onDockHeightChanged: { nextHeight in
                            if abs(composerHeight - nextHeight) > 1 {
                                composerHeight = nextHeight
                            }
                        }
                    )
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                    .padding(.leading, leadingSafeInset + 24)
                    .padding(.trailing, trailingSafeInset + 24)
                    .padding(.bottom, 14)
                    .allowsHitTesting(!modalActive)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .zIndex(5)
                }
            }
            .animation(.spring(response: 0.24, dampingFraction: 0.88), value: sidebarVisible)
            .animation(.easeInOut(duration: 0.2), value: workbenchVisible)
            .animation(.easeInOut(duration: 0.18), value: composerVisible)
            .onAppear {
                NSApp.applicationIconImage = BrandIconRenderer.appIconImage(isDark: isDarkNow)
                registry.updateCanvasSafeAreaInsets(
                    top: 60,
                    leading: leadingSafeInset,
                    bottom: bottomSafeInset,
                    trailing: trailingSafeInset
                )
            }
            .onChange(of: isDarkNow) { _, dark in
                NSApp.applicationIconImage = BrandIconRenderer.appIconImage(isDark: dark)
            }
            .onChange(of: leadingSafeInset) { _, nextLeading in
                registry.updateCanvasSafeAreaInsets(
                    top: 60,
                    leading: nextLeading,
                    bottom: bottomSafeInset,
                    trailing: trailingSafeInset
                )
            }
            .onChange(of: trailingSafeInset) { _, nextTrailing in
                registry.updateCanvasSafeAreaInsets(
                    top: 60,
                    leading: leadingSafeInset,
                    bottom: bottomSafeInset,
                    trailing: nextTrailing
                )
            }
            .onChange(of: bottomSafeInset) { _, nextBottom in
                registry.updateCanvasSafeAreaInsets(
                    top: 60,
                    leading: leadingSafeInset,
                    bottom: nextBottom,
                    trailing: trailingSafeInset
                )
            }
        }
        .ignoresSafeArea(.container, edges: .top)
        .background(SolirWindowChromeConfigurator())
        .sheet(isPresented: approvalSheetBinding) {
            if let item = activeApproval {
                SolirNativeSecurityApprovalSheet(approval: item, registry: registry)
            }
        }
    }
}

struct SolirTopFloatingHeaderBar: View {
    let registry: SolirNativeComponentRegistry
    @Binding var sidebarCollapsed: Bool
    let isCompact: Bool
    let pendingApprovalCount: Int
    var isQuickMenuOpen: Bool = false
    var onToggleQuickMenu: (() -> Void)? = nil
    var onWorkbenchClicked: (() -> Void)? = nil

    @Environment(\.colorScheme) private var colorScheme

    private let modules: [(id: String, titleKey: SolirTextKey, icon: String)] = [
        ("chat", .navChat, "bubble.left.and.bubble.right"),
        ("automation", .navAutomation, "bolt.horizontal"),
        ("employees", .navEmployees, "person.2"),
        ("market", .navMarket, "shippingbox"),
    ]

    private var isDarkNow: Bool {
        switch registry.projection.themePreference {
        case .dark:
            return true
        case .light:
            return false
        case .system:
            return colorScheme == .dark
        }
    }

    private var brandAccent: Color {
        if isDarkNow {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var activePillBg: Color {
        if isDarkNow {
            return Color.white.opacity(0.11)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255).opacity(0.09)
    }

    private var leftClusterLeadingPadding: CGFloat {
        if sidebarCollapsed || isCompact {
            return 72
        }
        return 0
    }

    private var outerLeadingPadding: CGFloat {
        if sidebarCollapsed {
            return 14
        }
        return 6
    }

    private func moduleTitleFontWeight(isActive: Bool) -> Font.Weight {
        if isActive {
            return .semibold
        }
        return .medium
    }

    private func moduleForegroundColor(isActive: Bool) -> Color {
        if isActive {
            return brandAccent
        }
        return Color.secondary
    }

    private func moduleBackgroundColor(isActive: Bool) -> Color {
        if isActive {
            return activePillBg
        }
        return Color.clear
    }

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            HStack(spacing: 12) {
                HStack(spacing: 8) {
                    if sidebarCollapsed || isCompact {
                        Button {
                            withAnimation(.spring(response: 0.24, dampingFraction: 0.88)) {
                                sidebarCollapsed.toggle()
                            }
                        } label: {
                            Image(systemName: "sidebar.leading")
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(.secondary)
                                .frame(width: 36, height: 36)
                                .glassEffect(.regular.interactive(), in: .circle)
                        }
                        .buttonStyle(.plain)
                        .help(registry.i18n.t(.toolbarToggleSidebar))
                    }

                    HStack(spacing: 2) {
                        ForEach(modules, id: \.id) { mod in
                            let isActive = registry.projection.activeTab == mod.id
                            let showLabel = !isCompact || isActive
                            Button {
                                registry.dispatchIntent(["kind": "nav.setTab", "tab": mod.id])
                            } label: {
                                HStack(spacing: 5) {
                                    if mod.id == "chat" {
                                        Image(nsImage: BrandIconRenderer.solirTemplateMark(size: 13))
                                            .renderingMode(.template)
                                            .frame(width: 13, height: 13)
                                    } else {
                                        Image(systemName: mod.icon)
                                            .font(.system(size: 11.5, weight: .medium))
                                    }
                                    if showLabel {
                                        Text(registry.i18n.t(mod.titleKey))
                                            .font(.system(size: 12, weight: moduleTitleFontWeight(isActive: isActive)))
                                    }
                                    if mod.id == "chat" && pendingApprovalCount > 0 {
                                        Circle()
                                            .fill(brandAccent)
                                            .frame(width: 5.5, height: 5.5)
                                    }
                                }
                                .padding(.horizontal, 10)
                                .frame(height: 28)
                                .foregroundStyle(moduleForegroundColor(isActive: isActive))
                                .background(
                                    moduleBackgroundColor(isActive: isActive),
                                    in: Capsule()
                                )
                                .contentShape(Capsule())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .frame(height: 36)
                    .padding(.horizontal, 4)
                    .glassEffect(.regular.interactive(), in: .capsule)
                }
                .padding(.leading, leftClusterLeadingPadding)

                Spacer(minLength: 8)

                if registry.projection.activeTab == "chat" {
                    HStack(spacing: 2) {
                        SolirHeaderPillButton(
                            icon: "square.grid.2x2",
                            isActive: isQuickMenuOpen,
                            showBadgeDot: pendingApprovalCount > 0
                        ) {
                            onToggleQuickMenu?()
                        }
                        .help(registry.i18n.t(.toolbarSessionOverview))

                        SolirHeaderPillButton(
                            icon: "sidebar.right",
                            isActive: registry.projection.workbenchOpen || registry.projection.sideChatOpen
                        ) {
                            onWorkbenchClicked?()
                        }
                        .help(registry.i18n.t(.toolbarWorkbenchTooltip))
                    }
                    .frame(height: 36)
                    .padding(.horizontal, 4)
                    .glassEffect(.regular.interactive(), in: .capsule)
                }
            }
        }
        .padding(.leading, outerLeadingPadding)
        .padding(.trailing, 14)
        .padding(.top, 10)
        .padding(.bottom, 12)
        .background(SolirTitlebarDragZoomRegion())
    }
}

struct SolirHeaderPillButton: View {
    var title: String? = nil
    var icon: String? = nil
    var isActive: Bool = false
    var showBadgeDot: Bool = false
    let action: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @State private var isHovered = false

    private var activeFg: Color {
        if colorScheme == .dark {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var activeBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.11)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255).opacity(0.09)
    }

    private var hoverBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.07)
        }
        return Color.black.opacity(0.05)
    }

    private var iconSize: CGFloat {
        if title == nil {
            return 13
        }
        return 12
    }

    private var horizontalPadding: CGFloat {
        if title == nil {
            return 0
        }
        return 9
    }

    private var minWidthValue: CGFloat? {
        if title == nil {
            return 30
        }
        return nil
    }

    private var foregroundColor: Color {
        if isActive || isHovered {
            return activeFg
        }
        return Color.secondary
    }

    private var backgroundColor: Color {
        if isActive {
            return activeBg
        }
        if isHovered {
            return hoverBg
        }
        return Color.clear
    }

    private var titleWeight: Font.Weight {
        if isActive {
            return .semibold
        }
        return .medium
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: iconSize, weight: .medium))
                }
                if let title {
                    Text(title)
                        .font(.system(size: 12, weight: titleWeight))
                }
            }
            .padding(.horizontal, horizontalPadding)
            .frame(minWidth: minWidthValue)
            .frame(height: 28)
            .foregroundStyle(foregroundColor)
            .background(backgroundColor, in: Capsule())
            .overlay(alignment: .topTrailing) {
                if showBadgeDot {
                    Circle()
                        .fill(Color.orange)
                        .frame(width: 5, height: 5)
                        .offset(x: -5, y: 5)
                }
            }
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
    }
}

struct SolirNativeSecurityApprovalSheet: View {
    let approval: SolirApprovalProjection
    let registry: SolirNativeComponentRegistry
    @State private var isSubmitting = false

    private var approveButtonLabel: String {
        if isSubmitting {
            return registry.i18n.t(.approvalAwaitingSignature)
        }
        return registry.i18n.t(.approvalApproveButton)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label(registry.i18n.t(.approvalTitle), systemImage: "exclamationmark.shield.fill")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(.red)

            Text(approval.title)
                .font(.system(size: 15, weight: .medium))

            VStack(alignment: .leading, spacing: 6) {
                LabeledContent(registry.i18n.t(.approvalActionLabel), value: approval.action)
                LabeledContent(registry.i18n.t(.approvalImpactScopeLabel), value: approval.impactScope)
                LabeledContent(registry.i18n.t(.approvalChannelLabel), value: approval.channel)
            }
            .font(.system(size: 12))
            .padding(12)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))

            Text(registry.i18n.t(.approvalDescription))
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)

            HStack {
                if approval.status != "pending" {
                    Spacer()
                    Button(registry.i18n.t(.workbenchCloseAria)) {
                        registry.dispatchIntent(["kind": "approval.openModal", "approvalId": NSNull()])
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Button(registry.i18n.t(.approvalDeferButton)) {
                        registry.dispatchIntent(["kind": "approval.openModal", "approvalId": NSNull()])
                    }
                    .buttonStyle(.bordered)
                    .disabled(isSubmitting)

                    Spacer()

                    Button(registry.i18n.t(.approvalRejectButton), role: .destructive) {
                        resolve(decision: "rejected", comment: "Rejected in native security modal")
                    }
                    .buttonStyle(.bordered)
                    .disabled(isSubmitting)

                    Button(approveButtonLabel) {
                        resolve(decision: "approved", comment: "Approved in native security modal")
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(isSubmitting)
                }
            }
        }
        .padding(22)
        .frame(width: 460)
        .onChange(of: approval.id) { _, _ in
            isSubmitting = false
        }
    }

    private func resolve(decision: String, comment: String) {
        guard !isSubmitting else { return }
        isSubmitting = true
        registry.dispatchIntent([
            "kind": "approval.resolve",
            "approvalId": approval.id,
            "decision": decision,
            "actor": "macOS Native Owner",
            "comment": comment,
            "idempotencyKey": "mac-ap-\(approval.id)-\(UUID().uuidString.prefix(8))",
        ])
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            isSubmitting = false
        }
    }
}
