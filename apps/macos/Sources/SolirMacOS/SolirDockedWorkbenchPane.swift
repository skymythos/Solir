import AppKit
import SwiftUI

enum SolirWorkbenchTabKind: Equatable {
    case diff
    case files
    case approvals
    case p2p
    case sideChat
    case sessionMcp
    case thread(String)
    case browser(UUID)
    case terminal(UUID)
}

struct SolirWorkbenchTab: Identifiable, Equatable {
    let id: UUID
    let kind: SolirWorkbenchTabKind

    init(id: UUID = UUID(), kind: SolirWorkbenchTabKind) {
        self.id = id
        self.kind = kind
    }
}

@MainActor
@Observable
final class SolirWorkbenchTabStore {
    var tabs: [SolirWorkbenchTab] = []
    var activeTabID: UUID? = nil

    let browserSession = SolirBrowserSession()
    let terminalSession = SolirTerminalSession()

    var activeTab: SolirWorkbenchTab? {
        guard let activeTabID else { return nil }
        return tabs.first(where: { $0.id == activeTabID })
    }

    var openBrowserCount: Int {
        tabs.filter {
            if case .browser = $0.kind { return true }
            return false
        }.count
    }

    var openTerminalCount: Int {
        tabs.filter {
            if case .terminal = $0.kind { return true }
            return false
        }.count
    }

    @discardableResult
    func openBrowserTab(url: String = "") -> SolirWorkbenchTab {
        let bid = browserSession.createTab(url: url)
        let tab = SolirWorkbenchTab(kind: .browser(bid))
        tabs.append(tab)
        activeTabID = tab.id
        return tab
    }

    @discardableResult
    func openTerminalTab(cwd: String) -> SolirWorkbenchTab {
        let tid = terminalSession.addTab(cwd: cwd).id
        let tab = SolirWorkbenchTab(kind: .terminal(tid))
        tabs.append(tab)
        activeTabID = tab.id
        return tab
    }

    @discardableResult
    func openSingletonTab(_ kind: SolirWorkbenchTabKind) -> SolirWorkbenchTab {
        if let existing = tabs.first(where: { $0.kind == kind }) {
            activeTabID = existing.id
            return existing
        }
        let tab = SolirWorkbenchTab(kind: kind)
        tabs.append(tab)
        activeTabID = tab.id
        return tab
    }

    func selectTab(_ id: UUID) {
        guard let target = tabs.first(where: { $0.id == id }) else { return }
        activeTabID = id
        switch target.kind {
        case .browser(let bid):
            browserSession.selectTab(bid)
        case .terminal(let tid):
            terminalSession.selectTab(tid)
        default:
            break
        }
    }

    func showNewTabLauncher() {
        activeTabID = nil
    }

    func closeTab(_ id: UUID) {
        guard let idx = tabs.firstIndex(where: { $0.id == id }) else { return }
        let removed = tabs.remove(at: idx)
        switch removed.kind {
        case .browser(let bid):
            browserSession.removeTab(id: bid)
        case .terminal(let tid):
            terminalSession.closeTab(tid)
        default:
            break
        }

        if activeTabID == id {
            if tabs.isEmpty {
                activeTabID = nil
            } else {
                let nextIdx = min(idx, tabs.count - 1)
                let nextTab = tabs[nextIdx]
                selectTab(nextTab.id)
            }
        }
    }
}

private struct SolirSideChatLocalMessage: Identifiable, Equatable {
    let id: UUID
    let role: String
    let text: String
}

/// Docked Layer 0 native macOS right split pane (`solir.inspector`) hosting unified Workbench tabs.
struct SolirDockedWorkbenchPane: View {
    let registry: SolirNativeComponentRegistry
    @Bindable var tabStore: SolirWorkbenchTabStore
    let width: CGFloat
    let composerHeight: CGFloat
    let isResizing: Bool
    let onResizeChanged: (CGFloat) -> Void
    let onResizeEnded: () -> Void
    let onResetWidth: () -> Void

    @Environment(\.colorScheme) private var colorScheme
    @State private var isHoveringResizeHandle = false
    @State private var expectedSelfWebTab: String? = nil
    @State private var expectedSelfSideChat: Bool? = nil
    @State private var launcherQuery = ""
    @State private var hoveredRowId: String? = nil
    @FocusState private var isLauncherSearchFocused: Bool
    @State private var diffQuery = ""
    @State private var fileQuery = ""
    @State private var sideChatDraft = ""
    @State private var sideChatEditorHeight: CGFloat = 42
    @State private var copiedPath: String?

    private var isShowingHome: Bool {
        tabStore.activeTab == nil
    }

    private var resolvedWorkspaceCwd: String {
        let activeDir = registry.projection.projects
            .first { $0.id == registry.projection.activeProjectId }?.dir
            ?? registry.projection.projects.first?.dir
        return SolirPTYProcess.resolveValidDirectory(activeDir)
    }

    private var isDarkNow: Bool {
        if registry.projection.themePreference == .dark { return true }
        if registry.projection.themePreference == .light { return false }
        return colorScheme == .dark
    }

    private var surfaceBg: Color {
        isDarkNow
            ? Color(red: 22 / 255, green: 22 / 255, blue: 24 / 255)
            : Color(red: 251 / 255, green: 248 / 255, blue: 243 / 255)
    }

    private var subtleCardBg: Color {
        isDarkNow
            ? Color(red: 30 / 255, green: 30 / 255, blue: 32 / 255)
            : Color(red: 245 / 255, green: 240 / 255, blue: 231 / 255)
    }

    private var dividerColor: Color {
        isDarkNow
            ? Color.white.opacity(0.09)
            : Color(red: 228 / 255, green: 221 / 255, blue: 209 / 255)
    }

    private var brandAccent: Color {
        isDarkNow
            ? Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
            : Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var brandAccentForeground: Color {
        isDarkNow
            ? Color(red: 13 / 255, green: 13 / 255, blue: 14 / 255)
            : Color(red: 250 / 255, green: 247 / 255, blue: 242 / 255)
    }

    private var pendingApprovalCount: Int {
        registry.projection.approvals.filter { $0.status == "pending" }.count
    }

    private var filteredDiffs: [SolirDiffProjection] {
        let q = diffQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return registry.projection.diffs }
        return registry.projection.diffs.filter { $0.path.lowercased().contains(q) }
    }

    private var filteredFiles: [SolirFileProjection] {
        let q = fileQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return registry.projection.files }
        return registry.projection.files.filter {
            $0.name.lowercased().contains(q) || $0.path.lowercased().contains(q)
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            headerBar

            if !isShowingHome {
                Rectangle()
                    .fill(dividerColor)
                    .frame(height: 1)
            }

            if let active = tabStore.activeTab {
                switch active.kind {
                case .sideChat:
                    sideChatBody
                case .diff:
                    diffTabView
                case .files:
                    filesTabView
                case .approvals:
                    approvalsTabView
                case .p2p:
                    p2pTabView
                case .sessionMcp:
                    sessionMcpTabView
                case .thread(let tid):
                    threadDetailView(threadId: tid)
                case .browser(let bid):
                    SolirEmbeddedBrowserView(
                        session: tabStore.browserSession,
                        isDark: isDarkNow,
                        isZh: registry.isZh,
                        surfaceBg: surfaceBg,
                        subtleCardBg: subtleCardBg,
                        dividerColor: dividerColor,
                        brandAccent: brandAccent,
                        showInternalTabStrip: false,
                        onNewBrowserTab: { openNewBrowserTab() }
                    )
                    .onAppear {
                        tabStore.browserSession.selectTab(bid)
                    }
                    .onChange(of: active.id) { _, _ in
                        tabStore.browserSession.selectTab(bid)
                    }
                case .terminal(let tid):
                    if let termTab = tabStore.terminalSession.tab(for: tid) {
                        SolirSystemTerminalView(
                            tab: termTab,
                            isDark: isDarkNow,
                            isZh: registry.isZh,
                            surfaceBg: surfaceBg,
                            subtleCardBg: subtleCardBg,
                            dividerColor: dividerColor,
                            brandAccent: brandAccent,
                            onNewTerminalTab: { openNewTerminalTab() },
                            onOpenInTerminalApp: {
                                tabStore.terminalSession.openInSystemTerminalApp(cwd: termTab.cwd)
                            }
                        )
                    } else {
                        workbenchHomeView
                    }
                }
            } else {
                workbenchHomeView
            }
        }
        .frame(width: width)
        .frame(maxHeight: .infinity)
        .background(surfaceBg)
        .overlay(alignment: .leading) {
            leadingResizeBorder
        }
        .onAppear {
            if registry.projection.sideChatOpen {
                _ = tabStore.openSingletonTab(.sideChat)
            }
        }
        .onChange(of: registry.projection.sideChatOpen) { _, open in
            if expectedSelfSideChat == open {
                expectedSelfSideChat = nil
                return
            }
            expectedSelfSideChat = nil
            if open {
                _ = tabStore.openSingletonTab(.sideChat)
            } else if tabStore.activeTab?.kind == .sideChat {
                tabStore.showNewTabLauncher()
            }
        }
        .onChange(of: registry.projection.workbenchTab) { _, nextTab in
            if expectedSelfWebTab == nextTab {
                expectedSelfWebTab = nil
                return
            }
            expectedSelfWebTab = nil
            if !registry.projection.sideChatOpen {
                _ = tabStore.openSingletonTab(singletonKind(for: nextTab))
            }
        }
    }

    // MARK: - Leading 1px Divider + Resize Handle

    private var leadingResizeBorder: some View {
        ZStack(alignment: .leading) {
            Rectangle()
                .fill((isResizing || isHoveringResizeHandle) ? brandAccent.opacity(0.32) : dividerColor)
                .frame(width: (isResizing || isHoveringResizeHandle) ? 2 : 1)
                .frame(maxHeight: .infinity)

            Color.clear
                .frame(width: 8)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .onHover { hovering in
                    if hovering && !isHoveringResizeHandle {
                        isHoveringResizeHandle = true
                        NSCursor.resizeLeftRight.push()
                    } else if !hovering && isHoveringResizeHandle {
                        isHoveringResizeHandle = false
                        NSCursor.pop()
                    }
                }
                .onDisappear {
                    if isHoveringResizeHandle {
                        isHoveringResizeHandle = false
                        NSCursor.pop()
                    }
                }
                .gesture(
                    DragGesture(minimumDistance: 1, coordinateSpace: .global)
                        .onChanged { value in
                            onResizeChanged(value.translation.width)
                        }
                        .onEnded { _ in
                            onResizeEnded()
                        }
                )
                .onTapGesture(count: 2) {
                    onResetWidth()
                }
                .help(registry.t("Drag to resize · Double-click to reset width", "拖拽调整宽度 · 双击重置默认宽度"))
        }
    }

    // MARK: - Unified Workbench Tab Bar Header

    private var headerBar: some View {
        HStack(spacing: 6) {
            if !tabStore.tabs.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(tabStore.tabs) { tab in
                            workbenchHeaderTabPill(tab)
                        }

                        Button {
                            showNewTabLauncher()
                        } label: {
                            Image(systemName: "plus")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(isShowingHome ? Color.primary : Color.secondary)
                                .frame(width: 26, height: 26)
                                .background(
                                    isShowingHome
                                        ? subtleCardBg
                                        : (hoveredRowId == "hdr-new-tab" ? Color.primary.opacity(0.06) : Color.clear),
                                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                                        .stroke(isShowingHome ? dividerColor : Color.clear, lineWidth: 1)
                                )
                                .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                        }
                        .buttonStyle(.plain)
                        .onHover { hoveredRowId = $0 ? "hdr-new-tab" : (hoveredRowId == "hdr-new-tab" ? nil : hoveredRowId) }
                        .help(registry.t("New Workbench Tab (Home)", "新建工作台标签页（首页）"))
                    }
                    .padding(.vertical, 2)
                }
            } else {
                Spacer(minLength: 0)
            }

            Spacer(minLength: 4)

            headerCloseButton(
                help: registry.projection.sideChatOpen
                    ? registry.i18n.t(.toolbarSideChatTooltip)
                    : registry.t("Close Workbench", "关闭工作台")
            ) {
                if registry.projection.sideChatOpen {
                    registry.dispatchIntent(["kind": "ui.toggleSideChat"])
                } else {
                    registry.dispatchIntent(["kind": "ui.toggleWorkbench"])
                }
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 48)
        .background(SolirTitlebarDragZoomRegion())
    }

    private func workbenchHeaderTabPill(_ tab: SolirWorkbenchTab) -> some View {
        let isActive = tabStore.activeTabID == tab.id
        let isHovered = hoveredRowId == "wtab-\(tab.id.uuidString)"
        let meta = tabMeta(for: tab)

        return HStack(spacing: 5) {
            Button {
                selectWorkbenchTabItem(tab)
            } label: {
                HStack(spacing: 5) {
                    if let dotColor = meta.dotColor {
                        Circle()
                            .fill(dotColor)
                            .frame(width: 5.5, height: 5.5)
                    } else {
                        Image(systemName: meta.icon)
                            .font(.system(size: 11, weight: isActive ? .semibold : .regular))
                            .foregroundStyle(meta.iconColor ?? (isActive ? brandAccent : .secondary))
                    }

                    Text(meta.title)
                        .font(.system(size: 11.5, weight: isActive ? .semibold : .medium))
                        .foregroundStyle(isActive ? .primary : .secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .frame(maxWidth: 132, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            Button {
                closeWorkbenchTabItem(tab)
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(isActive || isHovered ? .secondary : .tertiary)
                    .frame(width: 15, height: 15)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(registry.t("Close Tab", "关闭标签页"))
        }
        .padding(.leading, 8)
        .padding(.trailing, 5)
        .frame(height: 28)
        .background(
            isActive
                ? subtleCardBg
                : (isHovered ? Color.primary.opacity(0.045) : Color.clear),
            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .stroke(isActive ? dividerColor : Color.clear, lineWidth: 1)
        )
        .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .onHover { isHover in
            let key = "wtab-\(tab.id.uuidString)"
            hoveredRowId = isHover ? key : (hoveredRowId == key ? nil : hoveredRowId)
        }
    }

    private func tabMeta(for tab: SolirWorkbenchTab) -> (icon: String, title: String, dotColor: Color?, iconColor: Color?) {
        switch tab.kind {
        case .diff:
            return ("doc.text.magnifyingglass", registry.t("Review", "审查"), nil, nil)
        case .files:
            return ("folder", registry.t("Files", "文件"), nil, nil)
        case .approvals:
            return ("checkmark.shield", registry.t("Approvals", "审批"), nil, pendingApprovalCount > 0 ? .orange : nil)
        case .p2p:
            return ("dot.radiowaves.left.and.right", "Iroh P2P", nil, nil)
        case .sideChat:
            return ("bubble.left.and.text.bubble.right", registry.i18n.t(.toolbarSideChat), nil, nil)
        case .sessionMcp:
            return ("puzzlepiece.extension", registry.t("Session MCP", "会话 MCP"), nil, nil)
        case .thread(let tid):
            let th = (registry.projection.sessionThreads ?? []).first(where: { $0.id == tid })
            let dot: Color = {
                switch th?.status {
                case "running": return .green
                case "failed": return .red
                case "stopped": return .orange
                default: return .secondary
                }
            }()
            return ("arrow.triangle.branch", th?.title ?? tid, dot, nil)
        case .browser(let bid):
            let rawTitle = tabStore.browserSession.tab(for: bid)?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return ("globe", rawTitle.isEmpty || rawTitle == "Browser" ? registry.t("Browser", "浏览器") : rawTitle, nil, nil)
        case .terminal(let tid):
            let t = tabStore.terminalSession.tab(for: tid)
            let rawTitle = t?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let fallback = t?.shellName ?? SolirTerminalSession.defaultShellName
            let dot: Color = (t?.isRunning ?? false) ? .green : .orange
            return ("terminal", rawTitle.isEmpty ? fallback : rawTitle, dot, nil)
        }
    }

    private func headerCloseButton(help: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(width: 26, height: 26)
                .background(
                    hoveredRowId == "hdr-close" ? Color.primary.opacity(0.06) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 7, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hoveredRowId = $0 ? "hdr-close" : (hoveredRowId == "hdr-close" ? nil : hoveredRowId) }
        .help(help)
    }

    // MARK: - Centered Workbench Launcher Home

    private var workbenchHomeView: some View {
        let q = launcherQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let totalAdded = registry.projection.diffs.reduce(0) { $0 + $1.added }
        let totalDeleted = registry.projection.diffs.reduce(0) { $0 + $1.deleted }

        let allActions: [(id: String, icon: String, title: String, trailing: String?, badgeOrange: Bool, action: () -> Void)] = [
            (
                "act-diff",
                "doc.text.magnifyingglass",
                registry.t("Review Changes", "变更审查"),
                registry.projection.diffs.isEmpty ? nil : "+\(totalAdded) -\(totalDeleted)",
                false,
                { openWorkbenchTab("diff") }
            ),
            (
                "act-files",
                "folder",
                registry.t("Open File", "打开文件"),
                registry.projection.files.isEmpty ? nil : "\(registry.projection.files.count)",
                false,
                { openWorkbenchTab("files") }
            ),
            (
                "act-approvals",
                "checkmark.shield",
                registry.t("Approvals", "审批队列"),
                pendingApprovalCount > 0 ? "\(pendingApprovalCount) \(registry.t("Pending", "待审批"))" : nil,
                pendingApprovalCount > 0,
                { openWorkbenchTab("tasks") }
            ),
            (
                "act-terminal",
                "terminal",
                registry.i18n.t(.workbenchTabTerminal),
                tabStore.openTerminalCount > 0
                    ? "\(tabStore.openTerminalCount) \(registry.t("open", "已打开"))"
                    : registry.i18n.t(.workbenchTerminalReady),
                false,
                { openNewTerminalTab() }
            ),
            (
                "act-browser",
                "globe",
                registry.t("Browser", "内置浏览器"),
                tabStore.openBrowserCount > 0
                    ? "\(tabStore.openBrowserCount) \(registry.t("open", "已打开"))"
                    : "WebView",
                false,
                { openNewBrowserTab() }
            ),
            (
                "act-sidechat",
                "bubble.left.and.text.bubble.right",
                registry.t("Side Chat", "旁路对话"),
                registry.t("Ephemeral", "临时会话"),
                false,
                { openSideChatTab() }
            ),
        ]

        let visibleActions = q.isEmpty
            ? allActions
            : allActions.filter { $0.title.lowercased().contains(q) }
        let matchingDiffs = q.isEmpty
            ? []
            : Array(registry.projection.diffs.filter { $0.path.lowercased().contains(q) }.prefix(3))
        let matchingFiles = q.isEmpty
            ? []
            : Array(
                registry.projection.files.filter {
                    $0.name.lowercased().contains(q) || $0.path.lowercased().contains(q)
                }.prefix(3)
            )
        let pendingItems = registry.projection.approvals.filter { $0.status == "pending" }
        let recentDiffs = Array(registry.projection.diffs.prefix(3))

        return ScrollView {
            HStack {
                Spacer(minLength: 0)
                VStack(alignment: .leading, spacing: 20) {
                    // Airy search / URL bar (matching Screenshot 2)
                    HStack(spacing: 8) {
                        Image(systemName: SolirBrowserSession.looksLikeURL(launcherQuery) ? "globe" : "magnifyingglass")
                            .font(.system(size: 13))
                            .foregroundStyle(.secondary)
                        TextField(registry.t("Search or enter a URL", "搜索文件、工具或输入网址"), text: $launcherQuery)
                            .textFieldStyle(.plain)
                            .font(.system(size: 13))
                            .focused($isLauncherSearchFocused)
                            .onSubmit {
                                let trimmed = launcherQuery.trimmingCharacters(in: .whitespacesAndNewlines)
                                guard !trimmed.isEmpty else { return }
                                if SolirBrowserSession.looksLikeURL(trimmed) {
                                    openNewBrowserTab(url: trimmed)
                                    launcherQuery = ""
                                } else if let firstDiff = matchingDiffs.first {
                                    diffQuery = firstDiff.path
                                    openWorkbenchTab("diff")
                                } else if let firstFile = matchingFiles.first {
                                    fileQuery = firstFile.path
                                    openWorkbenchTab("files")
                                } else if let firstAction = visibleActions.first {
                                    firstAction.action()
                                }
                            }
                        if !launcherQuery.isEmpty {
                            Button {
                                launcherQuery = ""
                            } label: {
                                Image(systemName: "xmark.circle.fill")
                                    .font(.system(size: 12))
                                    .foregroundStyle(.tertiary)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 12)
                    .frame(height: 38)
                    .background(
                        isDarkNow ? subtleCardBg : Color.white.opacity(0.72),
                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(
                                isLauncherSearchFocused ? brandAccent.opacity(0.45) : dividerColor,
                                lineWidth: isLauncherSearchFocused ? 1.5 : 1
                            )
                    )

                    // Clean vertical action list (zero heavy card borders)
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(visibleActions, id: \.id) { item in
                            launcherMenuRow(
                                id: item.id,
                                icon: item.icon,
                                title: item.title,
                                trailing: item.trailing,
                                badgeOrange: item.badgeOrange,
                                action: item.action
                            )
                        }

                        if visibleActions.isEmpty && matchingDiffs.isEmpty && matchingFiles.isEmpty {
                            Text(registry.t("No matching tools or files", "未找到匹配的工具或文件"))
                                .font(.system(size: 12))
                                .foregroundStyle(.tertiary)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                        }
                    }

                    // Matching diffs/files when searching
                    if !matchingDiffs.isEmpty || !matchingFiles.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            Text(registry.t("Matching Files & Diffs", "匹配的文件与变更"))
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 8)

                            ForEach(matchingDiffs) { diff in
                                launcherMenuRow(
                                    id: "qdiff-\(diff.path)",
                                    icon: "doc.text.magnifyingglass",
                                    title: diff.path,
                                    trailing: "+\(diff.added) -\(diff.deleted)",
                                    badgeOrange: false
                                ) {
                                    diffQuery = diff.path
                                    openWorkbenchTab("diff")
                                }
                            }

                            ForEach(matchingFiles) { file in
                                launcherMenuRow(
                                    id: "qfile-\(file.path)",
                                    icon: file.kind == "directory" ? "folder" : "doc.text",
                                    title: file.path,
                                    trailing: nil,
                                    badgeOrange: false
                                ) {
                                    fileQuery = file.path
                                    openWorkbenchTab("files")
                                }
                            }
                        }
                    }

                    // Live Project Activity (100% real data)
                    VStack(alignment: .leading, spacing: 6) {
                        Text(registry.t("Project Activity", "项目状态"))
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8)

                        VStack(alignment: .leading, spacing: 2) {
                            ForEach(pendingItems) { ap in
                                launcherActivityRow(
                                    id: "ap-\(ap.id)",
                                    leadingDot: Color.orange,
                                    title: ap.title,
                                    trailing: registry.t("Pending", "待审批")
                                ) {
                                    registry.dispatchIntent(["kind": "approval.openModal", "approvalId": ap.id])
                                }
                            }

                            ForEach(recentDiffs) { diff in
                                launcherMenuRow(
                                    id: "rdiff-\(diff.path)",
                                    icon: "doc.text",
                                    title: diff.path,
                                    trailing: "+\(diff.added) -\(diff.deleted)",
                                    badgeOrange: false
                                ) {
                                    openWorkbenchTab("diff")
                                }
                            }

                            launcherActivityRow(
                                id: "act-solird",
                                leadingDot: registry.projection.runtimeMode == "live" ? Color.green : Color.orange,
                                title: registry.t("solird Control Plane", "solird 控制平面"),
                                trailing: registry.projection.runtimeMode == "live"
                                    ? registry.t("Live · Iroh P2P", "在线 · Iroh P2P")
                                    : registry.t("Offline", "离线")
                            ) {
                                openWorkbenchTab("p2p")
                            }

                            if registry.projection.projects.isEmpty {
                                launcherMenuRow(
                                    id: "act-bind-proj",
                                    icon: "folder.badge.plus",
                                    title: registry.t("Bind a local project", "绑定本地项目"),
                                    trailing: nil,
                                    badgeOrange: false
                                ) {
                                    registry.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
                                }
                            }
                        }
                    }
                }
                .frame(maxWidth: 380)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 24)
            .padding(.top, 36)
            .padding(.bottom, 24)
        }
    }

    private func singletonKind(for webTab: String) -> SolirWorkbenchTabKind {
        switch webTab {
        case "diff": return .diff
        case "files": return .files
        case "tasks": return .approvals
        default: return .p2p
        }
    }

    private func webTabString(for kind: SolirWorkbenchTabKind) -> String? {
        switch kind {
        case .diff: return "diff"
        case .files: return "files"
        case .approvals: return "tasks"
        case .p2p: return "p2p"
        default: return nil
        }
    }

    private func openWorkbenchTab(_ tab: String) {
        let kind = singletonKind(for: tab)
        let opened = tabStore.openSingletonTab(kind)
        syncHostProjection(for: opened.kind)
    }

    private func openNewBrowserTab(url: String = "") {
        let opened = tabStore.openBrowserTab(url: url)
        syncHostProjection(for: opened.kind)
    }

    private func openNewTerminalTab() {
        let opened = tabStore.openTerminalTab(cwd: resolvedWorkspaceCwd)
        syncHostProjection(for: opened.kind)
    }

    private func openSideChatTab() {
        let opened = tabStore.openSingletonTab(.sideChat)
        syncHostProjection(for: opened.kind)
    }

    private func showNewTabLauncher() {
        tabStore.showNewTabLauncher()
        if registry.projection.sideChatOpen {
            expectedSelfSideChat = false
            registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": registry.projection.workbenchTab])
        }
    }

    private func selectWorkbenchTabItem(_ tab: SolirWorkbenchTab) {
        tabStore.selectTab(tab.id)
        syncHostProjection(for: tab.kind)
    }

    private func closeWorkbenchTabItem(_ tab: SolirWorkbenchTab) {
        tabStore.closeTab(tab.id)
        if let active = tabStore.activeTab {
            syncHostProjection(for: active.kind)
        } else if registry.projection.sideChatOpen {
            expectedSelfSideChat = false
            registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": registry.projection.workbenchTab])
        }
    }

    private func syncHostProjection(for kind: SolirWorkbenchTabKind) {
        switch kind {
        case .sideChat:
            if !registry.projection.sideChatOpen {
                expectedSelfSideChat = true
                registry.dispatchIntent(["kind": "ui.toggleSideChat"])
            }
        default:
            let targetTab = webTabString(for: kind) ?? registry.projection.workbenchTab
            if registry.projection.sideChatOpen || webTabString(for: kind) != nil {
                if registry.projection.sideChatOpen {
                    expectedSelfSideChat = false
                }
                if registry.projection.workbenchTab != targetTab {
                    expectedSelfWebTab = targetTab
                }
                registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": targetTab])
            }
        }
    }

    private func launcherMenuRow(
        id: String,
        icon: String,
        title: String,
        trailing: String?,
        badgeOrange: Bool,
        action: @escaping () -> Void
    ) -> some View {
        let hovered = hoveredRowId == id
        return Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: icon)
                    .font(.system(size: 12.5, weight: .regular))
                    .foregroundStyle(.secondary)
                    .frame(width: 16, alignment: .center)
                Text(title)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 8)
                if let trailing {
                    Text(trailing)
                        .font(.system(size: 11, weight: badgeOrange ? .semibold : .regular, design: .monospaced))
                        .foregroundStyle(badgeOrange ? Color.orange : Color.secondary)
                        .padding(.horizontal, badgeOrange ? 6 : 0)
                        .padding(.vertical, badgeOrange ? 2 : 0)
                        .background(
                            badgeOrange ? Color.orange.opacity(0.12) : Color.clear,
                            in: Capsule()
                        )
                }
            }
            .padding(.horizontal, 10)
            .frame(height: 34)
            .background(
                hovered ? Color.primary.opacity(0.055) : Color.clear,
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { isHover in
            hoveredRowId = isHover ? id : (hoveredRowId == id ? nil : hoveredRowId)
        }
    }

    private func launcherActivityRow(
        id: String,
        leadingDot: Color,
        title: String,
        trailing: String,
        action: @escaping () -> Void
    ) -> some View {
        let hovered = hoveredRowId == id
        return Button(action: action) {
            HStack(spacing: 9) {
                Circle()
                    .fill(leadingDot)
                    .frame(width: 6.5, height: 6.5)
                    .frame(width: 16, alignment: .center)
                Text(title)
                    .font(.system(size: 12.5))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Spacer(minLength: 8)
                Text(trailing)
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 10)
            .frame(height: 32)
            .background(
                hovered ? Color.primary.opacity(0.055) : Color.clear,
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { isHover in
            hoveredRowId = isHover ? id : (hoveredRowId == id ? nil : hoveredRowId)
        }
    }

    // MARK: - Workbench Body

    private var diffTabView: some View {
        let items = filteredDiffs
        let totalAdded = items.reduce(0) { $0 + $1.added }
        let totalDeleted = items.reduce(0) { $0 + $1.deleted }
        let activeSession = registry.projection.sessions.first { $0.id == registry.projection.activeSessionId }
        let isWorktree = activeSession?.worktreeMode == "worktree"

        return VStack(spacing: 0) {
            VStack(spacing: 10) {
                searchField(placeholder: registry.t("Filter changed files...", "筛选变更文件..."), text: $diffQuery)

                if registry.projection.activeProjectId != nil {
                    HStack(spacing: 6) {
                        if isWorktree, let branch = activeSession?.branch, !branch.isEmpty {
                            HStack(spacing: 4) {
                                Image(systemName: "arrow.triangle.branch")
                                    .font(.system(size: 10))
                                Text(branch)
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        }
                        Button {
                            registry.dispatchIntent(["kind": "workspace.refreshDiff"])
                        } label: {
                            Label(registry.i18n.t(.workbenchRefreshDiff), systemImage: "arrow.clockwise")
                                .font(.system(size: 10.5, weight: .medium))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)

                        Spacer(minLength: 4)

                        if isWorktree, let sess = activeSession {
                            Button(registry.i18n.t(.workbenchMergeToMain)) {
                                registry.dispatchIntent([
                                    "kind": "session.merge",
                                    "sessionId": sess.id,
                                    "cleanupWorktree": false,
                                ])
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.mini)

                            Button(registry.i18n.t(.workbenchMergeAndArchive)) {
                                registry.dispatchIntent([
                                    "kind": "session.merge",
                                    "sessionId": sess.id,
                                    "cleanupWorktree": true,
                                ])
                            }
                            .buttonStyle(.borderedProminent)
                            .controlSize(.mini)
                        }
                    }
                }

                HStack(spacing: 8) {
                    Text(
                        registry.isZh
                            ? "\(items.count) 个变更文件"
                            : "\(items.count) changed \(items.count == 1 ? "file" : "files")"
                    )
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                    Spacer()
                    if totalAdded > 0 || totalDeleted > 0 {
                        HStack(spacing: 6) {
                            Text("+\(totalAdded)")
                                .foregroundStyle(Color.green)
                            Text("-\(totalDeleted)")
                                .foregroundStyle(Color.red)
                        }
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 10)

            Rectangle().fill(dividerColor).frame(height: 1)

            if items.isEmpty {
                emptyState(
                    icon: "doc.text.magnifyingglass",
                    title: registry.projection.diffs.isEmpty
                        ? registry.t("No Pending Diffs", "暂无待审查变更")
                        : registry.t("No Matching Diffs", "无匹配变更文件"),
                    subtitle: registry.projection.diffs.isEmpty
                        ? registry.t("File modifications from active runs will appear here.", "运行任务产生的文件修改会显示在这里。")
                        : registry.t("Try clearing or changing your file filter.", "尝试清空或更换文件筛选关键词。")
                )
            } else {
                ScrollView {
                    LazyVStack(spacing: 6) {
                        ForEach(items) { diff in
                            diffRow(diff)
                        }
                    }
                    .padding(12)
                }
            }
        }
    }

    private func diffRow(_ diff: SolirDiffProjection) -> some View {
        let split = splitPath(diff.path)
        let isCopied = copiedPath == diff.path

        return Button {
            copyPathToPasteboard(diff.path)
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "doc.text")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
                    .frame(width: 18)

                VStack(alignment: .leading, spacing: 2) {
                    Text(split.name)
                        .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if !split.dir.isEmpty {
                        Text(split.dir)
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }

                Spacer(minLength: 8)

                if isCopied {
                    Text(registry.t("Copied", "已复制"))
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(.secondary)
                } else {
                    HStack(spacing: 5) {
                        Text("+\(diff.added)")
                            .foregroundStyle(Color.green)
                        Text("-\(diff.deleted)")
                            .foregroundStyle(Color.red)
                    }
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 9)
            .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(dividerColor, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        .help("\(registry.t("Click to copy path", "点击复制路径")): \(diff.path)")
    }

    private var filesTabView: some View {
        let items = filteredFiles

        return VStack(spacing: 0) {
            VStack(spacing: 10) {
                searchField(placeholder: registry.t("Filter project files...", "筛选项目文件..."), text: $fileQuery)

                HStack {
                    Text(
                        registry.isZh
                            ? "\(items.count) 项"
                            : "\(items.count) \(items.count == 1 ? "item" : "items")"
                    )
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                    Spacer()
                }
            }
            .padding(.horizontal, 14)
            .padding(.top, 12)
            .padding(.bottom, 10)

            Rectangle().fill(dividerColor).frame(height: 1)

            if items.isEmpty {
                emptyState(
                    icon: "folder",
                    title: registry.projection.files.isEmpty
                        ? registry.t("No Project Files", "暂无项目文件")
                        : registry.t("No Matching Files", "无匹配文件"),
                    subtitle: registry.projection.files.isEmpty
                        ? registry.t("Indexed project files for the current session appear here.", "当前会话索引到的项目文件会显示在这里。")
                        : registry.t("Try a different filename or path filter.", "尝试更换文件名或路径筛选词。")
                )
            } else {
                ScrollView {
                    LazyVStack(spacing: 4) {
                        ForEach(items) { file in
                            fileRow(file)
                        }
                    }
                    .padding(12)
                }
            }
        }
    }

    private func fileRow(_ file: SolirFileProjection) -> some View {
        let isDir = file.kind == "directory"
        let isCopied = copiedPath == file.path

        return Button {
            copyPathToPasteboard(file.path)
        } label: {
            HStack(spacing: 9) {
                Image(systemName: isDir ? "folder.fill" : "doc.text")
                    .font(.system(size: 12))
                    .foregroundStyle(isDir ? brandAccent : .secondary)
                    .frame(width: 16)

                VStack(alignment: .leading, spacing: 1.5) {
                    Text(file.name)
                        .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if file.path != file.name {
                        Text(file.path)
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(.tertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }

                Spacer(minLength: 8)

                if isCopied {
                    Text(registry.t("Copied", "已复制"))
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(subtleCardBg.opacity(0.65), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .help("\(registry.t("Click to copy path", "点击复制路径")): \(file.path)")
    }

    private var approvalsTabView: some View {
        let approvals = registry.projection.approvals

        return Group {
            if approvals.isEmpty {
                emptyState(
                    icon: "checkmark.shield",
                    title: registry.t("No Approvals", "暂无审批请求"),
                    subtitle: registry.t("High-risk tool executions awaiting Layer 2 sign-off will appear here.", "等待 Layer 2 高安全等级签核的高风险工具调用会显示在这里。")
                )
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(approvals) { ap in
                            approvalCard(ap)
                        }
                    }
                    .padding(14)
                }
            }
        }
    }

    private func approvalCard(_ ap: SolirApprovalProjection) -> some View {
        let statusColor: Color = switch ap.status {
        case "approved": .green
        case "rejected": .red
        default: .orange
        }

        let statusLabel: String = switch ap.status {
        case "approved": registry.t("APPROVED", "已批准")
        case "rejected": registry.t("REJECTED", "已拒绝")
        default: registry.t("PENDING", "待审批")
        }

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                Text(ap.title)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
                Text(statusLabel)
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundStyle(statusColor)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(statusColor.opacity(0.14), in: Capsule())
            }

            Text(ap.action)
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(surfaceBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .stroke(dividerColor, lineWidth: 1)
                )

            HStack(spacing: 6) {
                Text("\(registry.t("Scope", "影响范围")): \(ap.impactScope)")
                Text("·")
                Text("\(registry.t("Channel", "来源渠道")): \(ap.channel)")
            }
            .font(.system(size: 11))
            .foregroundStyle(.tertiary)

            if ap.status == "pending" {
                Button {
                    registry.dispatchIntent(["kind": "approval.openModal", "approvalId": ap.id])
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.shield")
                            .font(.system(size: 12, weight: .semibold))
                        Text(registry.t("Review Approval", "查看审批"))
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(brandAccentForeground)
                    .frame(maxWidth: .infinity)
                    .frame(height: 32)
                    .background(brandAccent, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(12)
        .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(dividerColor, lineWidth: 1)
        )
    }

    private var p2pTabView: some View {
        let p2p = registry.projection.p2p

        return ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Label(registry.t("Decentralized Iroh P2P", "去中心化 Iroh P2P"), systemImage: "dot.radiowaves.left.and.right")
                            .font(.system(size: 13, weight: .semibold))
                        Spacer()
                        Text(
                            p2p.centralizedCloud
                                ? registry.t("Custom Relay", "自定义中继")
                                : registry.t("Zero-Cloud Local First", "无云端本地优先")
                        )
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.green)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Color.green.opacity(0.12), in: Capsule())
                    }

                    Divider()

                    infoRow(label: registry.t("Transport", "传输协议"), value: p2p.transport)
                    infoRow(label: registry.t("PQC Handshake", "后量子握手"), value: p2p.pqcHandshake)
                    infoRow(
                        label: registry.t("Cloud Dependency", "中心云依赖"),
                        value: p2p.centralizedCloud
                            ? registry.t("BYO Relay Enabled", "已启用自建中继")
                            : registry.t("None (Direct mDNS / QUIC)", "无（mDNS / QUIC 直连）")
                    )
                }
                .padding(14)
                .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .stroke(dividerColor, lineWidth: 1)
                )

                Button {
                    openNewTerminalTab()
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "terminal")
                            .font(.system(size: 13))
                            .foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(registry.t("System Terminal", "系统终端"))
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(.primary)
                            Text(
                                registry.isZh
                                    ? "交互式 \(SolirTerminalSession.defaultShellName) 登录 Shell"
                                    : "Interactive \(SolirTerminalSession.defaultShellName) login shell"
                            )
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.tertiary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(dividerColor, lineWidth: 1)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
            .padding(14)
        }
    }

    private func infoRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(value)
                .font(.system(size: 11.5, weight: .medium, design: .monospaced))
                .foregroundStyle(.primary)
                .lineLimit(1)
        }
    }

    // MARK: - Session Thread & MCP Drill-Down Views

    private func threadDetailView(threadId: String) -> some View {
        let threads = registry.projection.sessionThreads ?? []
        guard let th = threads.first(where: { $0.id == threadId }) else {
            return AnyView(
                emptyState(
                    icon: "arrow.triangle.branch",
                    title: registry.t("Thread Not Found", "未找到该线程"),
                    subtitle: threadId
                )
            )
        }
        let statusColor: Color = {
            switch th.status {
            case "running": return .green
            case "failed": return .red
            case "stopped": return .orange
            default: return .secondary
            }
        }()
        let statusLabel: String = {
            switch th.status {
            case "running": return registry.t("Running", "运行中")
            case "failed": return registry.t("Failed", "失败")
            case "stopped": return registry.t("Stopped", "已停止")
            default: return registry.t("Completed", "已完成")
            }
        }()

        return AnyView(
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Image(systemName: "arrow.triangle.branch")
                                .font(.system(size: 13))
                                .foregroundStyle(.secondary)
                            Text(th.title)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(.primary)
                            Spacer(minLength: 6)
                            Text(statusLabel)
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(statusColor)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(statusColor.opacity(0.14), in: Capsule())
                        }
                        Divider()
                        infoRow(
                            label: registry.t("Worker / CLI", "执行器"),
                            value: th.employeeName.map { "\($0) · \(th.cli)" } ?? th.cli
                        )
                        infoRow(label: registry.t("Branch", "工作分支"), value: th.branch)
                        infoRow(
                            label: registry.t("Diff", "代码变更"),
                            value: th.diffFileCount > 0
                                ? "\(th.diffFileCount) \(registry.t("files", "文件")) (+\(th.added) -\(th.deleted))"
                                : registry.t("No diff", "无变更")
                        )

                        HStack(spacing: 8) {
                            Button(registry.i18n.t(.sidebarOpenThreadChat)) {
                                registry.dispatchIntent(["kind": "session.select", "sessionId": th.id])
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)

                            if !th.branch.isEmpty && th.branch != "direct" {
                                Button(registry.i18n.t(.sidebarMergeThread)) {
                                    registry.dispatchIntent([
                                        "kind": "session.merge",
                                        "sessionId": th.id,
                                        "cleanupWorktree": false,
                                    ])
                                }
                                .buttonStyle(.borderedProminent)
                                .controlSize(.small)
                            }
                        }
                        .padding(.top, 4)
                    }
                    .padding(14)
                    .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .stroke(dividerColor, lineWidth: 1)
                    )

                    if let prompt = th.prompt, !prompt.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(registry.t("Task Prompt", "线程任务指令"))
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Text(prompt)
                                .font(.system(size: 12))
                                .foregroundStyle(.primary)
                                .textSelection(.enabled)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(dividerColor, lineWidth: 1)
                        )
                    }

                    if let err = th.error, !err.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(registry.t("Error", "异常信息"))
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Color.red)
                            Text(err)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(Color.red)
                                .textSelection(.enabled)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(Color.red.opacity(0.28), lineWidth: 1)
                        )
                    }

                    if let output = th.output, !output.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(registry.t("Thread Output", "执行输出"))
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Text(output)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.primary)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(12)
                        .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .stroke(dividerColor, lineWidth: 1)
                        )
                    }
                }
                .padding(14)
            }
        )
    }

    private var sessionMcpTabView: some View {
        let items = registry.projection.sessionMcpUsage ?? []
        let totalTools = registry.projection.sessionToolCallCount ?? 0

        return Group {
            if items.isEmpty {
                emptyState(
                    icon: "puzzlepiece.extension",
                    title: registry.t("No MCP Usage in This Session", "本次会话暂未调用 MCP"),
                    subtitle: totalTools > 0
                        ? (registry.isZh ? "本次会话共记录 \(totalTools) 次内置工具调用，未触发外部 MCP 服务。" : "\(totalTools) built-in tool calls recorded; no external MCP server invoked yet.")
                        : registry.t("Mounted or called MCP servers in the current session will appear here.", "当前会话中挂载或实际调用的 MCP 服务及工具明细会显示在这里。")
                )
            } else {
                ScrollView {
                    LazyVStack(spacing: 10) {
                        HStack {
                            Text(registry.isZh ? "本次会话 MCP 服务 (\(items.count))" : "Session MCP Servers (\(items.count))")
                                .font(.system(size: 11.5, weight: .semibold))
                                .foregroundStyle(.secondary)
                            Spacer()
                            if totalTools > 0 {
                                Text(registry.isZh ? "\(totalTools) 次总工具调用" : "\(totalTools) total calls")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(.tertiary)
                            }
                        }

                        ForEach(items) { item in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(spacing: 8) {
                                    Circle()
                                        .fill(item.hasError ? Color.red : (item.active ? Color.green : Color.secondary))
                                        .frame(width: 6, height: 6)
                                    Text(item.server)
                                        .font(.system(size: 13, weight: .semibold))
                                        .foregroundStyle(.primary)
                                    Spacer()
                                    if item.mounted {
                                        Text(registry.t("Mounted", "已挂载"))
                                            .font(.system(size: 10, weight: .medium))
                                            .foregroundStyle(.secondary)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(Color.primary.opacity(0.06), in: Capsule())
                                    }
                                    Text(registry.isZh ? "\(item.callCount) 次" : "\(item.callCount)x")
                                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                        .foregroundStyle(item.hasError ? Color.red : Color.primary)
                                }

                                if !item.tools.isEmpty {
                                    VStack(alignment: .leading, spacing: 4) {
                                        ForEach(item.tools, id: \.self) { toolName in
                                            Text(toolName)
                                                .font(.system(size: 11, design: .monospaced))
                                                .foregroundStyle(.secondary)
                                                .padding(.horizontal, 8)
                                                .padding(.vertical, 3)
                                                .background(Color.primary.opacity(0.045), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                                        }
                                    }
                                }
                            }
                            .padding(12)
                            .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .stroke(dividerColor, lineWidth: 1)
                            )
                        }
                    }
                    .padding(14)
                }
            }
        }
    }

    // MARK: - Side Chat Body

    private var sideChatComposerInnerBg: Color {
        colorScheme == .dark
            ? Color.black.opacity(0.28)
            : Color.white.opacity(0.56)
    }

    private var sideChatComposerOuterBg: Color {
        colorScheme == .dark
            ? Color(red: 26 / 255, green: 26 / 255, blue: 28 / 255).opacity(0.76)
            : Color(red: 251 / 255, green: 248 / 255, blue: 243 / 255).opacity(0.84)
    }

    private var canSendSideChat: Bool {
        !sideChatDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func sideChatMarkdownText(_ content: String, isUser: Bool) -> Text {
        if !isUser,
           let parsed = try? AttributedString(
               markdown: content,
               options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
           )
        {
            return Text(parsed)
        }
        return Text(content)
    }

    private var sideChatBody: some View {
        let messages = registry.projection.sideChatMessages ?? []
        let outerShape = RoundedRectangle(cornerRadius: 22, style: .continuous)
        let innerShape = RoundedRectangle(cornerRadius: 17, style: .continuous)

        return VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        if messages.isEmpty {
                            VStack(alignment: .leading, spacing: 8) {
                                Text(registry.t("Ephemeral Scratchpad", "临时旁路草稿本"))
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(.primary)
                                Text(
                                    registry.t(
                                        "Ask quick follow-ups, sanity-check ideas, or inspect a diff without polluting your primary thread context.",
                                        "快速追问、验证思路或查看代码差异，不会污染主对话线程上下文。"
                                    )
                                )
                                .font(.system(size: 12))
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14)
                            .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .stroke(dividerColor, lineWidth: 1)
                            )
                        } else {
                            ForEach(messages) { msg in
                                HStack {
                                    if msg.role == "user" { Spacer(minLength: 28) }
                                    VStack(alignment: .leading, spacing: 5) {
                                        if msg.role != "user", msg.streaming == true, msg.content.isEmpty {
                                            HStack(spacing: 5) {
                                                Circle()
                                                    .fill(Color.primary.opacity(0.55))
                                                    .frame(width: 5, height: 5)
                                                Text(registry.t("Thinking…", "思考中…"))
                                                    .font(.system(size: 12))
                                                    .foregroundStyle(.secondary)
                                            }
                                        } else {
                                            sideChatMarkdownText(msg.content, isUser: msg.role == "user")
                                                .font(.system(size: 12.5))
                                                .foregroundStyle(.primary)
                                                .textSelection(.enabled)
                                        }
                                    }
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 9)
                                    .background(
                                        subtleCardBg,
                                        in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                                            .stroke(dividerColor, lineWidth: 1)
                                    )
                                    .id(msg.id)
                                    if msg.role != "user" { Spacer(minLength: 28) }
                                }
                            }
                        }
                    }
                    .padding(14)
                }
                .onChange(of: messages.last?.content) { _, _ in
                    if let lastId = messages.last?.id {
                        proxy.scrollTo(lastId, anchor: .bottom)
                    }
                }
            }

            // Two-tier Liquid Glass aligned Side Chat composer matching SolirNativeComposerDock geometry
            VStack(spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: "bubble.left.and.text.bubble.right")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(.secondary)
                    Text(registry.t("Side Chat", "旁路对话"))
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(.primary)
                    Text("·")
                        .foregroundStyle(.tertiary)
                    Text(registry.projection.selectedCli)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                    Spacer()
                }
                .padding(.horizontal, 8)
                .padding(.top, 2)
                .frame(height: 24)

                VStack(spacing: 8) {
                    SolirNativeComposerTextView(
                        text: $sideChatDraft,
                        measuredHeight: $sideChatEditorHeight,
                        placeholder: registry.t(
                            "Ask a quick follow-up… (Enter to send, Shift+Enter for newline)",
                            "输入快速追问…（Enter 发送，Shift+Enter 换行）"
                        ),
                        onSubmit: sendSideChat
                    )
                    .frame(height: sideChatEditorHeight)

                    HStack(spacing: 8) {
                        Text(registry.t("Isolated context", "独立上下文"))
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 6)
                        Spacer(minLength: 8)
                        Button(action: sendSideChat) {
                            Image(systemName: "arrow.up")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(canSendSideChat ? brandAccentForeground : Color.secondary)
                                .frame(width: 32, height: 32)
                                .background(
                                    canSendSideChat ? brandAccent : Color.primary.opacity(0.08),
                                    in: Circle()
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(!canSendSideChat)
                        .help(registry.t("Send follow-up (Return)", "发送追问 (Return)"))
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(sideChatComposerInnerBg, in: innerShape)
                .overlay(innerShape.stroke(dividerColor, lineWidth: 1))
            }
            .padding(5)
            .frame(minHeight: max(composerHeight, 128), alignment: .bottom)
            .background(sideChatComposerOuterBg, in: outerShape)
            .overlay(outerShape.stroke(dividerColor, lineWidth: 1))
            .shadow(color: .black.opacity(colorScheme == .dark ? 0.24 : 0.08), radius: 14, y: 4)
            .padding(.horizontal, 14)
            .padding(.bottom, 14)
        }
    }

    // MARK: - Helpers

    private func searchField(placeholder: String, text: Binding<String>) -> some View {
        HStack(spacing: 7) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11.5))
                .foregroundStyle(.tertiary)
            TextField(placeholder, text: text)
                .textFieldStyle(.plain)
                .font(.system(size: 12))
            if !text.wrappedValue.isEmpty {
                Button {
                    text.wrappedValue = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.tertiary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 32)
        .background(subtleCardBg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .stroke(dividerColor, lineWidth: 1)
        )
    }

    private func emptyState(icon: String, title: String, subtitle: String) -> some View {
        VStack(spacing: 8) {
            Spacer(minLength: 24)
            Image(systemName: icon)
                .font(.system(size: 22, weight: .light))
                .foregroundStyle(.tertiary)
            Text(title)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.secondary)
            Text(subtitle)
                .font(.system(size: 11.5))
                .foregroundStyle(.tertiary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 260)
            Spacer(minLength: 24)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(20)
    }

    private func splitPath(_ raw: String) -> (name: String, dir: String) {
        let ns = raw as NSString
        let name = ns.lastPathComponent
        let dir = ns.deletingLastPathComponent
        return (name.isEmpty ? raw : name, dir == "." ? "" : dir)
    }

    private func copyPathToPasteboard(_ path: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(path, forType: .string)
        copiedPath = path
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            if copiedPath == path {
                copiedPath = nil
            }
        }
    }

    private func sendSideChat() {
        let trimmed = sideChatDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        sideChatDraft = ""
        sideChatEditorHeight = 42
        registry.dispatchIntent([
            "kind": "sidechat.send",
            "prompt": trimmed,
            "idempotencyKey": "side-\(UUID().uuidString)",
        ])
    }
}
