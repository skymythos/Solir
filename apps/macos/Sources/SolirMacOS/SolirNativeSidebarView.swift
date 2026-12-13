import SwiftUI

struct SolirNativeSidebarView: View {
    @Bindable var registry: SolirNativeComponentRegistry
    @Binding var searchText: String
    let onCollapse: () -> Void
    @State private var searchExpanded = false
    @Environment(\.colorScheme) private var colorScheme

    private var sidebarTint: Color {
        if colorScheme == .dark {
            return Color(red: 22 / 255, green: 22 / 255, blue: 24 / 255).opacity(0.55)
        }
        return Color(red: 252 / 255, green: 249 / 255, blue: 243 / 255).opacity(0.72)
    }

    private var activeRowBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.09)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255).opacity(0.09)
    }

    private var brandAccent: Color {
        if colorScheme == .dark {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var shadowOpacity: Double {
        if colorScheme == .dark {
            return 0.18
        }
        return 0.10
    }

    private var normalizedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var isReviewRailOpen: Bool {
        registry.projection.reviewRailOpen == true
    }

    private var pendingApprovals: [SolirApprovalProjection] {
        registry.projection.approvals.filter { $0.status == "pending" }
    }

    private var pendingSessionIds: Set<String> {
        var ids = Set<String>()
        for approval in pendingApprovals {
            if let sid = approval.sessionId, !sid.isEmpty {
                ids.insert(sid)
            }
        }
        return ids
    }

    private var unreadSessionIds: Set<String> {
        Set(registry.projection.unreadSessionIds ?? [])
    }

    private var quickChatSessions: [SolirSessionProjection] {
        let query = normalizedQuery
        let projectless = registry.projection.sessions.filter { sess in
            let hasProject = sess.projectId != nil && !(sess.projectId ?? "").isEmpty
            if hasProject {
                return false
            }
            if query.isEmpty {
                return true
            }
            return sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query)
        }
        return sortSessionsByRecency(projectless)
    }

    private var visibleProjects: [SolirProjectProjection] {
        let query = normalizedQuery
        guard !query.isEmpty else {
            return registry.projection.projects
        }
        return registry.projection.projects.filter { proj in
            if proj.name.lowercased().contains(query)
                || proj.dir.lowercased().contains(query)
                || proj.branch.lowercased().contains(query)
            {
                return true
            }
            return registry.projection.sessions.contains { sess in
                sess.projectId == proj.id
                    && (sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query))
            }
        }
    }

    var body: some View {
        let paneShape = RoundedRectangle(cornerRadius: 20, style: .continuous)

        VStack(spacing: 0) {
            sidebarTopStrip
            sidebarHeaderActions
            if isReviewRailOpen {
                reviewQueueScroll
            } else {
                standardSidebarScroll
            }
            sidebarFooter
        }
        .clipShape(paneShape)
        .glassEffect(.regular.tint(sidebarTint), in: paneShape)
        .shadow(color: .black.opacity(shadowOpacity), radius: 18, y: 6)
        .padding(.top, 10)
        .padding(.bottom, 10)
        .padding(.leading, 10)
        .padding(.trailing, 8)
        .frame(width: 266)
    }

    private var sidebarTopStrip: some View {
        HStack(spacing: 4) {
            Spacer().frame(width: 72)
            Spacer()

            Button {
                withAnimation(.easeInOut(duration: 0.16)) {
                    if searchExpanded && !searchText.isEmpty {
                        searchText = ""
                    }
                    searchExpanded.toggle()
                }
            } label: {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(searchToggleColor)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .help(registry.i18n.t(.sidebarSearchPlaceholder))

            Button(action: onCollapse) {
                Image(systemName: "sidebar.leading")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .help(registry.i18n.t(.toolbarCollapseSidebar))
        }
        .frame(height: 36)
        .padding(.horizontal, 10)
        .padding(.bottom, 4)
        .background(SolirTitlebarDragZoomRegion())
    }

    private var searchToggleColor: Color {
        if searchExpanded || !searchText.isEmpty {
            return brandAccent
        }
        return Color.secondary
    }

    private var sidebarHeaderActions: some View {
        VStack(spacing: 2) {
            SolirSidebarDestinationRow(
                icon: "plus",
                title: registry.i18n.t(.sidebarNewChat),
                isActive: false,
                activeRowBg: activeRowBg,
                brandAccent: brandAccent
            ) {
                registry.dispatchIntent([
                    "kind": "session.create",
                    "title": registry.i18n.t(.sidebarNewChat),
                ])
            }

            SolirSidebarDestinationRow(
                icon: "clock",
                title: registry.i18n.t(.navAutomation),
                isActive: registry.projection.activeTab == "automation",
                activeRowBg: activeRowBg,
                brandAccent: brandAccent
            ) {
                registry.dispatchIntent(["kind": "nav.setTab", "tab": "automation"])
            }

            SolirSidebarDestinationRow(
                icon: "person.2",
                title: registry.i18n.t(.navEmployees),
                isActive: registry.projection.activeTab == "employees",
                activeRowBg: activeRowBg,
                brandAccent: brandAccent
            ) {
                registry.dispatchIntent(["kind": "nav.setTab", "tab": "employees"])
            }

            SolirSidebarDestinationRow(
                icon: "puzzlepiece.extension",
                title: registry.i18n.t(.navMarket),
                isActive: registry.projection.activeTab == "market",
                activeRowBg: activeRowBg,
                brandAccent: brandAccent
            ) {
                registry.dispatchIntent(["kind": "nav.setTab", "tab": "market"])
            }

            if searchExpanded || !searchText.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass")
                        .font(.system(size: 11.5))
                        .foregroundStyle(.tertiary)
                    TextField(registry.i18n.t(.sidebarSearchPlaceholder), text: $searchText)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12.5))
                    if !searchText.isEmpty {
                        Button {
                            searchText = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.tertiary)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: 30)
                .background(
                    Color.primary.opacity(0.05),
                    in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 9, style: .continuous)
                        .stroke(Color.primary.opacity(0.08), lineWidth: 1)
                )
                .padding(.top, 5)
            }

            Rectangle()
                .fill(Color.primary.opacity(0.07))
                .frame(height: 1)
                .padding(.horizontal, 4)
                .padding(.top, 7)
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 8)
    }

    private var standardSidebarScroll: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                projectsSection
                quickChatsSection
            }
            .padding(.horizontal, 8)
        }
    }

    private var quickChatsSection: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(registry.i18n.t(.sidebarQuickChats).uppercased())
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(.tertiary)
                .padding(.horizontal, 8)
                .padding(.bottom, 2)

            if quickChatSessions.isEmpty {
                Text(registry.i18n.t(.sidebarNoChatsYet))
                    .font(.system(size: 12))
                    .foregroundStyle(.tertiary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
            } else {
                ForEach(quickChatSessions) { sess in
                    SolirFloatingSessionRow(
                        registry: registry,
                        sess: sess,
                        isActive: registry.projection.activeTab == "chat" && sess.id == registry.projection.activeSessionId,
                        isUnread: unreadSessionIds.contains(sess.id),
                        needsApproval: sess.pendingApproval || pendingSessionIds.contains(sess.id),
                        indented: false,
                        activeRowBg: activeRowBg,
                        brandAccent: brandAccent
                    )
                }
            }
        }
    }

    private var projectsSection: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(registry.i18n.t(.sidebarWorkspaces).uppercased())
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.tertiary)
                Spacer()
                Button {
                    registry.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(registry.i18n.t(.sidebarAddProjectAria))
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 2)

            if visibleProjects.isEmpty {
                Button {
                    registry.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                        Text(registry.i18n.t(.sidebarNoProjectsYet))
                            .font(.system(size: 12))
                            .foregroundStyle(.secondary)
                        Spacer()
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
                    .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
            } else {
                ForEach(visibleProjects) { proj in
                    SolirFloatingProjectRow(
                        registry: registry,
                        proj: proj,
                        projectSessions: sessionsForProject(proj),
                        unreadSessionIds: unreadSessionIds,
                        pendingSessionIds: pendingSessionIds,
                        activeRowBg: activeRowBg,
                        brandAccent: brandAccent
                    )
                }
            }
        }
    }

    private var reviewQueueScroll: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Button {
                        registry.dispatchIntent(["kind": "ade.setReviewRailOpen", "open": false])
                    } label: {
                        Label(registry.i18n.t(.reviewBackToSidebar), systemImage: "chevron.left")
                            .font(.system(size: 12, weight: .medium))
                    }
                    .buttonStyle(.plain)
                    Spacer()
                    Text(registry.i18n.t(.reviewTitle))
                        .font(.system(size: 12.5, weight: .semibold))
                }
                .padding(.horizontal, 8)

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(registry.i18n.t(.reviewPendingApprovals).uppercased())
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                        Spacer()
                        if !pendingApprovals.isEmpty {
                            Text("\(pendingApprovals.count)")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(.orange)
                        }
                    }
                    .padding(.horizontal, 8)

                    if pendingApprovals.isEmpty {
                        Text(registry.i18n.t(.reviewNoApprovals))
                            .font(.system(size: 12))
                            .foregroundStyle(.tertiary)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                    } else {
                        ForEach(pendingApprovals) { approval in
                            reviewApprovalRow(approval)
                        }
                    }
                }

                VStack(alignment: .leading, spacing: 4) {
                    HStack {
                        Text(registry.i18n.t(.reviewChangedFiles).uppercased())
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.tertiary)
                        Spacer()
                        if !registry.projection.diffs.isEmpty {
                            Text("\(registry.projection.diffs.count)")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                    }
                    .padding(.horizontal, 8)

                    if registry.projection.diffs.isEmpty {
                        Text(registry.i18n.t(.reviewNoDiffs))
                            .font(.system(size: 12))
                            .foregroundStyle(.tertiary)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                    } else {
                        ForEach(registry.projection.diffs) { diff in
                            reviewDiffRow(diff)
                        }
                    }
                }
            }
            .padding(.horizontal, 8)
        }
    }

    private var sidebarFooter: some View {
        let isSettingsActive = registry.projection.activeTab == "settings"
        return HStack(spacing: 8) {
            Button {
                registry.dispatchIntent(["kind": "nav.setTab", "tab": "settings"])
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 12))
                    Text(registry.i18n.t(.sidebarSettings))
                        .font(.system(size: 12.5, weight: footerWeight(isSettingsActive)))
                }
                .foregroundStyle(footerColor(isSettingsActive))
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(
                    footerRowBg(isSettingsActive),
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            if !pendingApprovals.isEmpty {
                Button {
                    registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": "tasks"])
                } label: {
                    HStack(spacing: 5) {
                        Circle()
                            .fill(Color.red)
                            .frame(width: 6, height: 6)
                        Text(
                            registry.i18n.tCount(
                                one: .sidebarPendingCountOne,
                                other: .sidebarPendingCountOther,
                                count: pendingApprovals.count
                            )
                        )
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.red)
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 24)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .overlay(alignment: .top) {
            Rectangle().fill(Color.primary.opacity(0.08)).frame(height: 1)
        }
    }

    private func reviewApprovalRow(_ approval: SolirApprovalProjection) -> some View {
        Button {
            registry.dispatchIntent(["kind": "approval.openModal", "approvalId": approval.id])
        } label: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.shield.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(.orange)
                    Text(approval.title)
                        .font(.system(size: 12, weight: .medium))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if let risk = approval.riskLevel, !risk.isEmpty {
                        Text(risk.uppercased())
                            .font(.system(size: 9.5, design: .monospaced))
                            .foregroundStyle(.orange)
                    }
                }
                Text(approval.action)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func reviewDiffRow(_ diff: SolirDiffProjection) -> some View {
        Button {
            openDiffInCanvas(diff.path)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "doc.text")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                Text(diff.path)
                    .font(.system(size: 11, design: .monospaced))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("+\(diff.added)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.green)
                Text("-\(diff.deleted)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.red)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func openDiffInCanvas(_ path: String) {
        if registry.projection.activeTab != "chat" {
            registry.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        var tabPayload: [String: Any] = [
            "id": "diff:\(path)",
            "kind": "diff",
            "title": path,
            "targetId": path,
            "order": 0,
            "isPreview": true,
        ]
        if let activeProj = registry.projection.activeProjectId {
            tabPayload["projectId"] = activeProj
        }
        var upsert: [String: Any] = [
            "kind": "workspaceTab.upsert",
            "tab": tabPayload,
            "activate": true,
        ]
        if registry.projection.workspaceLayoutMode == "chat" || registry.projection.workspaceLayoutMode == nil {
            upsert["layoutMode"] = "split"
        }
        registry.dispatchIntent(upsert)
        registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": "diff"])
    }

    private func sessionsForProject(_ proj: SolirProjectProjection) -> [SolirSessionProjection] {
        let query = normalizedQuery
        let matched = registry.projection.sessions.filter { sess in
            guard sess.projectId == proj.id else { return false }
            if query.isEmpty { return true }
            return sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query)
        }
        return sortSessionsByRecency(matched)
    }

    private func sortSessionsByRecency(_ sessions: [SolirSessionProjection]) -> [SolirSessionProjection] {
        sessions.sorted { lhs, rhs in
            (lhs.updatedAt ?? "") > (rhs.updatedAt ?? "")
        }
    }

    private func footerWeight(_ isActive: Bool) -> Font.Weight {
        if isActive {
            return .semibold
        }
        return .medium
    }

    private func footerColor(_ isActive: Bool) -> Color {
        if isActive {
            return .primary
        }
        return .secondary
    }

    private func footerRowBg(_ isActive: Bool) -> Color {
        if isActive {
            return activeRowBg
        }
        return .clear
    }
}

private struct SolirFloatingSessionRow: View {
    let registry: SolirNativeComponentRegistry
    let sess: SolirSessionProjection
    let isActive: Bool
    let isUnread: Bool
    let needsApproval: Bool
    let indented: Bool
    let activeRowBg: Color
    let brandAccent: Color
    @State private var isHovered = false

    private var isWorktree: Bool {
        sess.worktreeMode == "worktree"
    }

    private var isStreaming: Bool {
        (sess.running == true) || (registry.projection.isStreaming && isActive)
    }

    private var rowBg: Color {
        if isActive {
            return activeRowBg
        }
        if isHovered {
            return Color.primary.opacity(0.05)
        }
        return Color.clear
    }

    private var rowFontSize: CGFloat {
        if indented {
            return 12
        }
        return 12.5
    }

    private var rowHeight: CGFloat {
        if indented {
            return 28
        }
        return 30
    }

    private var rowWeight: Font.Weight {
        if isActive {
            return .semibold
        }
        return .regular
    }

    private var rowForeground: Color {
        if isActive {
            return .primary
        }
        return .secondary
    }

    private var chevronHoverOpacity: Double {
        if isHovered {
            return 0
        }
        return 1
    }

    private var hoverActionOpacity: Double {
        if isHovered {
            return 1
        }
        return 0
    }

    private var iconTint: Color {
        if isActive {
            return brandAccent
        }
        return .secondary
    }

    var body: some View {
        Button {
            registry.dispatchIntent(["kind": "session.select", "sessionId": sess.id])
        } label: {
            HStack(spacing: 6) {
                if isUnread {
                    Circle()
                        .fill(brandAccent)
                        .frame(width: 5.5, height: 5.5)
                }
                if isStreaming {
                    ProgressView()
                        .controlSize(.mini)
                }
                if indented && isWorktree {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.system(size: 10.5))
                        .foregroundStyle(iconTint)
                }
                Text(sess.title)
                    .lineLimit(1)
                    .font(.system(size: rowFontSize, weight: rowWeight))
                    .foregroundStyle(rowForeground)
                Spacer(minLength: 4)
                if needsApproval {
                    Circle()
                        .fill(Color.orange)
                        .frame(width: 6, height: 6)
                }
                Text(sess.cli)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.tertiary)
                    .opacity(chevronHoverOpacity)
            }
            .padding(.horizontal, 9)
            .frame(height: rowHeight)
            .background(rowBg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .overlay(alignment: .trailing) {
            Button {
                registry.dispatchIntent([
                    "kind": "session.setArchived",
                    "sessionId": sess.id,
                    "archived": true,
                ])
            } label: {
                Image(systemName: "archivebox")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(registry.i18n.t(.sidebarArchiveChat))
            .padding(.trailing, 5)
            .opacity(hoverActionOpacity)
            .allowsHitTesting(isHovered)
        }
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.12)) {
                isHovered = hovering
            }
        }
        .contextMenu {
            Button {
                registry.dispatchIntent(["kind": "session.select", "sessionId": sess.id])
            } label: {
                Label(registry.i18n.t(.sidebarOpenChat), systemImage: "bubble.left")
            }
            if isWorktree {
                Button {
                    registry.dispatchIntent([
                        "kind": "session.merge",
                        "sessionId": sess.id,
                        "cleanupWorktree": false,
                    ])
                } label: {
                    Label(registry.i18n.t(.sidebarMergeThread), systemImage: "arrow.triangle.branch")
                }
            }
            Button {
                registry.dispatchIntent([
                    "kind": "session.setArchived",
                    "sessionId": sess.id,
                    "archived": true,
                ])
            } label: {
                Label(registry.i18n.t(.sidebarArchiveChat), systemImage: "archivebox")
            }
            Divider()
            Button(role: .destructive) {
                registry.dispatchIntent(["kind": "session.delete", "sessionId": sess.id])
            } label: {
                Label(registry.i18n.t(.sidebarDeleteChat), systemImage: "trash")
            }
        }
    }
}

private struct SolirFloatingProjectRow: View {
    let registry: SolirNativeComponentRegistry
    let proj: SolirProjectProjection
    let projectSessions: [SolirSessionProjection]
    let unreadSessionIds: Set<String>
    let pendingSessionIds: Set<String>
    let activeRowBg: Color
    let brandAccent: Color

    @State private var isHovered = false
    @State private var isExpanded = true
    @State private var worktreePopoverOpen = false

    private var mainSession: SolirSessionProjection? {
        if let mainId = proj.mainSessionId, !mainId.isEmpty,
           let matched = projectSessions.first(where: { $0.id == mainId }) {
            return matched
        }
        return projectSessions.first(where: { ($0.parentSessionId ?? "").isEmpty && $0.worktreeMode != "worktree" })
    }

    private var childThreads: [SolirSessionProjection] {
        let mainId = mainSession?.id
        return projectSessions.filter { $0.id != mainId }
    }

    private var isProjectSelected: Bool {
        registry.projection.activeProjectId == proj.id
    }

    private var isMainFocused: Bool {
        registry.projection.activeSessionId.isEmpty || registry.projection.activeSessionId == mainSession?.id
    }

    private var isMainActive: Bool {
        registry.projection.activeTab == "chat" && isProjectSelected && isMainFocused
    }

    private var mainStreaming: Bool {
        (mainSession?.running == true) || (registry.projection.isStreaming && isMainActive)
    }

    private var mainUnread: Bool {
        mainSession.map { unreadSessionIds.contains($0.id) } ?? false
    }

    private var mainNeedsApproval: Bool {
        mainSession.map { $0.pendingApproval || pendingSessionIds.contains($0.id) } ?? false
    }

    private var rowBg: Color {
        if isMainActive {
            return activeRowBg
        }
        if isHovered {
            return Color.primary.opacity(0.05)
        }
        return Color.clear
    }

    private var chevronIcon: String {
        if isExpanded {
            return "chevron.down"
        }
        return "chevron.right"
    }

    private var folderTint: Color {
        if isMainActive {
            return brandAccent
        }
        return .secondary
    }

    private var titleWeight: Font.Weight {
        if isMainActive {
            return .semibold
        }
        return .regular
    }

    private var titleTint: Color {
        if isMainActive {
            return .primary
        }
        return .secondary
    }

    private var metaOpacity: Double {
        if isHovered {
            return 0
        }
        return 1
    }

    private var hoverOpacity: Double {
        if isHovered {
            return 1
        }
        return 0
    }

    private var dirCount: Int {
        proj.dirs?.count ?? 1
    }

    private var dirTooltip: String {
        if let dirs = proj.dirs, !dirs.isEmpty {
            return "\(dirs.joined(separator: "\n")) · \(registry.i18n.t(.sidebarMainChat))"
        }
        return "\(proj.dir) · \(registry.i18n.t(.sidebarMainChat))"
    }

    private var projWorktrees: [SolirWorktreeProjection] {
        registry.projection.worktrees?[proj.id] ?? []
    }

    private var branchDisplay: String {
        if projWorktrees.count > 1 {
            return "\(proj.branch) · \(projWorktrees.count)"
        }
        return proj.branch
    }

    private func createThread() {
        isExpanded = true
        registry.dispatchIntent([
            "kind": "session.create",
            "title": "Thread #\(childThreads.count + 1)",
            "projectId": proj.id,
            "parentSessionId": mainSession?.id ?? "",
            "useWorktree": false,
        ])
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 2) {
                Button {
                    withAnimation(.easeInOut(duration: 0.14)) {
                        isExpanded.toggle()
                    }
                } label: {
                    Image(systemName: chevronIcon)
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(.tertiary)
                        .frame(width: 16, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                Button {
                    registry.dispatchIntent(["kind": "project.select", "projectId": proj.id])
                } label: {
                    HStack(spacing: 6) {
                        if mainUnread {
                            Circle()
                                .fill(brandAccent)
                                .frame(width: 5.5, height: 5.5)
                        }
                        if mainStreaming {
                            ProgressView()
                                .controlSize(.mini)
                        }
                        Image(systemName: "folder")
                            .font(.system(size: 12))
                            .foregroundStyle(folderTint)
                        Text(proj.name)
                            .lineLimit(1)
                            .font(.system(size: 12.5, weight: titleWeight))
                            .foregroundStyle(titleTint)
                        Spacer(minLength: 4)
                        if mainNeedsApproval {
                            Circle()
                                .fill(Color.orange)
                                .frame(width: 6, height: 6)
                        }
                        HStack(spacing: 5) {
                            if dirCount > 1 {
                                Text("\(dirCount) \(registry.i18n.t(.sidebarDirsUnit))")
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(.secondary)
                            }
                            if !proj.branch.isEmpty {
                                Text(branchDisplay)
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(.tertiary)
                            }
                        }
                        .opacity(metaOpacity)
                    }
                    .padding(.trailing, 9)
                    .frame(maxWidth: .infinity)
                    .frame(height: 30)
                    .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
            }
            .padding(.leading, 4)
            .background(rowBg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .overlay(alignment: .trailing) {
                HStack(spacing: 2) {
                    Button(action: createThread) {
                        Image(systemName: "plus")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 22, height: 22)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(registry.i18n.t(.sidebarNewThread))

                    Button {
                        registry.dispatchIntent([
                            "kind": "project.setArchived",
                            "projectId": proj.id,
                            "archived": true,
                        ])
                    } label: {
                        Image(systemName: "archivebox")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                            .frame(width: 22, height: 22)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(registry.i18n.t(.sidebarArchiveProject))
                }
                .padding(.trailing, 5)
                .opacity(hoverOpacity)
                .allowsHitTesting(isHovered)
            }
            .popover(isPresented: $worktreePopoverOpen, arrowEdge: .trailing) {
                SolirWorktreePopoverContent(
                    registry: registry,
                    project: proj,
                    worktrees: projWorktrees
                )
            }
            .help(dirTooltip)
            .onHover { hovering in
                withAnimation(.easeInOut(duration: 0.12)) {
                    isHovered = hovering
                }
            }
            .contextMenu {
                Button("\(registry.i18n.t(.sidebarOpenProject)) · \(registry.i18n.t(.sidebarMainChat))") {
                    registry.dispatchIntent(["kind": "project.select", "projectId": proj.id])
                }
                Button(action: createThread) {
                    Label(registry.i18n.t(.sidebarNewThread), systemImage: "plus")
                }
                if proj.isGitRepo != false {
                    Button {
                        worktreePopoverOpen = true
                        registry.dispatchIntent(["kind": "worktree.list", "projectId": proj.id])
                    } label: {
                        Label(registry.i18n.t(.worktreeTitle), systemImage: "arrow.triangle.branch")
                    }
                }
                Button {
                    registry.dispatchIntent([
                        "kind": "project.setArchived",
                        "projectId": proj.id,
                        "archived": true,
                    ])
                } label: {
                    Label(registry.i18n.t(.sidebarArchiveProject), systemImage: "archivebox")
                }
                Divider()
                Button(role: .destructive) {
                    registry.dispatchIntent(["kind": "project.delete", "projectId": proj.id])
                } label: {
                    Label(registry.i18n.t(.sidebarDeleteProject), systemImage: "trash")
                }
            }

            if isExpanded && !childThreads.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(childThreads) { th in
                        SolirFloatingSessionRow(
                            registry: registry,
                            sess: th,
                            isActive: registry.projection.activeTab == "chat" && th.id == registry.projection.activeSessionId,
                            isUnread: unreadSessionIds.contains(th.id),
                            needsApproval: th.pendingApproval || pendingSessionIds.contains(th.id),
                            indented: true,
                            activeRowBg: activeRowBg,
                            brandAccent: brandAccent
                        )
                    }
                }
                .padding(.leading, 14)
                .overlay(alignment: .leading) {
                    Rectangle()
                        .fill(Color.primary.opacity(0.09))
                        .frame(width: 1)
                        .padding(.leading, 10)
                        .padding(.vertical, 2)
                }
            }
        }
        .onChange(of: isProjectSelected) { _, selected in
            if selected {
                isExpanded = true
            }
        }
    }
}

private struct SolirWorktreePopoverContent: View {
    let registry: SolirNativeComponentRegistry
    let project: SolirProjectProjection
    let worktrees: [SolirWorktreeProjection]
    @State private var newName = ""
    @State private var newBranch = ""

    private var activePath: String {
        registry.projection.activeWorktreePathByProjectId?[project.id] ?? project.dir
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(registry.i18n.t(.worktreeTitle))
                    .font(.headline)
                Spacer()
                Button {
                    registry.dispatchIntent(["kind": "worktree.list", "projectId": project.id])
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .buttonStyle(.borderless)
                .help(registry.i18n.t(.worktreeRefresh))
            }

            if worktrees.isEmpty {
                Text(registry.i18n.t(.worktreeEmpty))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(worktrees) { wt in
                        worktreeItemRow(wt)
                    }
                }
            }

            Divider()

            VStack(spacing: 6) {
                TextField(registry.i18n.t(.worktreeNamePlaceholder), text: $newName)
                    .textFieldStyle(.roundedBorder)
                TextField(registry.i18n.t(.worktreeBranchPlaceholder), text: $newBranch)
                    .textFieldStyle(.roundedBorder)
                Button {
                    createWorktree()
                } label: {
                    Label(registry.i18n.t(.worktreeCreate), systemImage: "plus")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(14)
        .frame(width: 280)
    }

    private func worktreeItemRow(_ wt: SolirWorktreeProjection) -> some View {
        let isSelected = wt.path == activePath
        return HStack(spacing: 6) {
            Button {
                registry.dispatchIntent([
                    "kind": "worktree.select",
                    "projectId": project.id,
                    "path": wt.path,
                ])
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.triangle.branch")
                        .foregroundStyle(worktreeIconColor(isSelected: isSelected))
                    Text(worktreeDisplayLabel(wt))
                        .font(.caption.monospaced())
                        .lineLimit(1)
                    if wt.isMain {
                        Text(registry.i18n.t(.worktreeMainBadge))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    if wt.dirty {
                        Text(registry.i18n.t(.worktreeDirtyBadge))
                            .font(.caption2)
                            .foregroundStyle(.orange)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if !wt.isMain {
                Button(role: .destructive) {
                    registry.dispatchIntent([
                        "kind": "worktree.delete",
                        "projectId": project.id,
                        "worktreeId": wt.id,
                        "path": wt.path,
                    ])
                } label: {
                    Image(systemName: "trash")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
                .help(registry.i18n.t(.worktreeDelete))
            }
        }
    }

    private func worktreeIconColor(isSelected: Bool) -> Color {
        if isSelected {
            return Color.accentColor
        }
        return Color.secondary
    }

    private func worktreeDisplayLabel(_ wt: SolirWorktreeProjection) -> String {
        if !wt.branch.isEmpty {
            return wt.branch
        }
        return wt.id
    }

    private func createWorktree() {
        let trimmedName = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else { return }
        var intent: [String: Any] = [
            "kind": "worktree.create",
            "projectId": project.id,
            "name": trimmedName,
        ]
        let trimmedBranch = newBranch.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedBranch.isEmpty {
            intent["branch"] = trimmedBranch
        }
        registry.dispatchIntent(intent)
        newName = ""
        newBranch = ""
    }
}

private struct SolirSidebarDestinationRow: View {
    let icon: String
    let title: String
    let isActive: Bool
    let activeRowBg: Color
    let brandAccent: Color
    let action: () -> Void
    @State private var isHovered = false

    private var rowBg: Color {
        if isActive {
            return activeRowBg
        }
        if isHovered {
            return Color.primary.opacity(0.05)
        }
        return Color.clear
    }

    private var titleWeight: Font.Weight {
        if isActive {
            return .semibold
        }
        return .regular
    }

    private var foregroundColor: Color {
        if isActive {
            return .primary
        }
        return .secondary
    }

    private var iconTint: Color {
        if isActive {
            return brandAccent
        }
        return .secondary
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(iconTint)
                    .frame(width: 16, height: 16)
                Text(title)
                    .font(.system(size: 13, weight: titleWeight))
                    .foregroundStyle(foregroundColor)
                    .lineLimit(1)
                Spacer(minLength: 4)
            }
            .padding(.horizontal, 10)
            .frame(height: 31)
            .background(rowBg, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.12)) {
                isHovered = hovering
            }
        }
    }
}
