import SwiftUI

struct SolirMacChromeSidebarView: View {
    @Bindable var store: SolirMacChromeStore
    @State private var worktreePopoverProjectId: String? = nil
    @Environment(\.colorScheme) private var colorScheme

    private let defaultNavDestinations = ["home", "review", "automation", "agents", "market"]

    private var normalizedQuery: String {
        store.searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var activeRowBg: Color {
        if colorScheme == .dark {
            return Color.white.opacity(0.10)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255).opacity(0.09)
    }

    private var brandAccent: Color {
        if colorScheme == .dark {
            return Color(red: 244 / 255, green: 244 / 255, blue: 245 / 255)
        }
        return Color(red: 22 / 255, green: 21 / 255, blue: 19 / 255)
    }

    private var pendingApprovals: [SolirChromeApproval] {
        store.projection.approvals.filter { $0.status == "pending" }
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
        Set(store.projection.unreadSessionIds)
    }

    private var reviewBadgeCount: Int {
        pendingApprovals.count + store.projection.diffs.count + store.projection.browserAnnotations.count
    }

    private var navDestinations: [String] {
        let configured = store.projection.pinnedDestinations.filter { $0 != "settings" }
        if !configured.isEmpty {
            return configured
        }
        return defaultNavDestinations
    }

    private var pinnedWorkspaceTabs: [SolirChromeWorkspaceTab] {
        store.projection.workspaceTabs.filter { tab in
            tab.pinned == true && tab.isPreview != true
        }
    }

    private var quickChatSessions: [SolirChromeSession] {
        let query = normalizedQuery
        let projectless = store.projection.sessions.filter { sess in
            if let pid = sess.projectId, !pid.isEmpty {
                return false
            }
            if query.isEmpty {
                return true
            }
            return sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query)
        }
        return sortSessionsByRecency(projectless)
    }

    private var visibleProjects: [SolirChromeProject] {
        let query = normalizedQuery
        guard !query.isEmpty else {
            return store.projection.projects
        }
        return store.projection.projects.filter { proj in
            if proj.name.lowercased().contains(query)
                || proj.dir.lowercased().contains(query)
                || proj.branch.lowercased().contains(query)
            {
                return true
            }
            return store.projection.sessions.contains { sess in
                sess.projectId == proj.id
                    && (sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query))
            }
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            concentricTopHeaderBar

            if store.projection.reviewRailOpen {
                reviewQueueBody
            } else {
                standardSidebarBody
            }
            sidebarFooter
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea(.container, edges: .top)
    }

    private var concentricTopHeaderBar: some View {
        HStack(spacing: 4) {
            Spacer().frame(width: 72)
            Spacer()

            Button {
                store.dispatchIntent([
                    "kind": "session.create",
                    "title": store.strings.text(.sidebarNewChat),
                ])
            } label: {
                Image(systemName: "square.and.pencil")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .help(store.strings.text(.sidebarNewChat))

            Button {
                store.onSidebarToggleRequested?()
            } label: {
                Image(systemName: "sidebar.leading")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
            }
            .buttonStyle(.plain)
            .help(store.strings.text(.toolbarCollapseSidebar))
        }
        .frame(height: 36)
        .padding(.horizontal, 10)
        .padding(.bottom, 4)
        .background(SolirTitlebarDragZoomRegion())
    }

    private var standardSidebarBody: some View {
        VStack(spacing: 0) {
            topControlsBlock

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 12) {
                    destinationsBlock

                    Rectangle()
                        .fill(Color.primary.opacity(0.06))
                        .frame(height: 1)
                        .padding(.horizontal, 8)

                    if !pinnedWorkspaceTabs.isEmpty {
                        pinnedTabsBlock
                    }
                    projectsBlock
                    quickChatsBlock
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 10)
            }
        }
    }

    private var topControlsBlock: some View {
        VStack(spacing: 8) {
            Button {
                store.dispatchIntent([
                    "kind": "session.create",
                    "title": store.strings.text(.sidebarNewChat),
                ])
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "plus")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(brandAccent)
                    Text(store.strings.text(.sidebarNewChat))
                        .font(.system(size: 12.5, weight: .medium))
                    Spacer()
                }
                .foregroundStyle(.primary)
                .padding(.horizontal, 11)
                .frame(height: 32)
                .background(
                    Color.primary.opacity(0.06),
                    in: RoundedRectangle(cornerRadius: 10, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .stroke(Color.primary.opacity(0.09), lineWidth: 1)
                )
            }
            .buttonStyle(.plain)

            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.system(size: 11.5))
                    .foregroundStyle(.tertiary)
                TextField(store.strings.text(.sidebarSearchPlaceholder), text: $store.searchText)
                    .textFieldStyle(.plain)
                    .font(.system(size: 12.5))
                if !store.searchText.isEmpty {
                    Button {
                        store.searchText = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.system(size: 11.5))
                            .foregroundStyle(.tertiary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 11)
            .frame(height: 30)
            .background(
                Color.primary.opacity(0.05),
                in: RoundedRectangle(cornerRadius: 10, style: .continuous)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .stroke(Color.primary.opacity(0.08), lineWidth: 1)
            )
        }
        .padding(.horizontal, 10)
        .padding(.top, 6)
        .padding(.bottom, 10)
    }

    private var destinationsBlock: some View {
        VStack(alignment: .leading, spacing: 2) {
            ForEach(navDestinations, id: \.self) { dest in
                SolirChromeDestinationRow(
                    title: destinationTitle(dest),
                    icon: destinationIcon(dest),
                    badgeCount: badgeCountForDestination(dest),
                    isActive: store.projection.activeDestination == dest,
                    activeRowBg: activeRowBg,
                    brandAccent: brandAccent
                ) {
                    store.projection.activeDestination = dest
                    store.dispatchIntent(["kind": "ade.selectDestination", "destination": dest])
                }
            }
        }
    }

    private var pinnedTabsBlock: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(store.strings.text(.adePinnedSection).uppercased())
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(.tertiary)
                .padding(.horizontal, 8)
                .padding(.bottom, 2)

            ForEach(pinnedWorkspaceTabs) { tab in
                SolirChromePinnedTabRow(
                    tab: tab,
                    isActive: store.projection.activeWorkspaceTabId == tab.id,
                    activeRowBg: activeRowBg
                ) {
                    store.dispatchIntent(["kind": "workspaceTab.select", "tabId": tab.id])
                }
            }
        }
    }

    private var projectsBlock: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(store.strings.text(.sidebarWorkspaces).uppercased())
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.tertiary)
                Spacer()
                Button {
                    store.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 20, height: 20)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(store.strings.text(.sidebarAddProjectAria))
            }
            .padding(.horizontal, 8)
            .padding(.bottom, 2)

            if visibleProjects.isEmpty {
                Button {
                    store.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "folder.badge.plus")
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                        Text(store.strings.text(.sidebarNoProjectsYet))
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
                    projectSection(proj)
                }
            }
        }
    }

    private func projectSection(_ proj: SolirChromeProject) -> some View {
        let projWorktrees = store.projection.worktrees[proj.id] ?? []
        let isPopoverOpen = Binding(
            get: { worktreePopoverProjectId == proj.id },
            set: { open in
                if open {
                    worktreePopoverProjectId = proj.id
                    store.dispatchIntent(["kind": "worktree.list", "projectId": proj.id])
                    return
                }
                if worktreePopoverProjectId == proj.id {
                    worktreePopoverProjectId = nil
                }
            }
        )

        return VStack(alignment: .leading, spacing: 2) {
            SolirChromeProjectRow(
                store: store,
                proj: proj,
                worktrees: projWorktrees,
                isActive: store.projection.activeProjectId == proj.id,
                activeRowBg: activeRowBg,
                brandAccent: brandAccent,
                isWorktreePopoverOpen: isPopoverOpen
            )

            ForEach(sessionsForProject(proj.id)) { sess in
                SolirChromeSessionRow(
                    store: store,
                    sess: sess,
                    indented: true,
                    isActive: store.projection.activeSessionId == sess.id,
                    isUnread: unreadSessionIds.contains(sess.id),
                    isStreaming: store.projection.isStreaming && store.projection.activeSessionId == sess.id,
                    needsApproval: sess.pendingApproval || pendingSessionIds.contains(sess.id),
                    activeRowBg: activeRowBg
                )
            }
        }
    }

    private var quickChatsBlock: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(store.strings.text(.sidebarQuickChats).uppercased())
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(.tertiary)
                .padding(.horizontal, 8)
                .padding(.bottom, 2)

            if quickChatSessions.isEmpty {
                Text(store.strings.text(.sidebarNoChatsYet))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
            } else {
                ForEach(quickChatSessions) { sess in
                    SolirChromeSessionRow(
                        store: store,
                        sess: sess,
                        indented: false,
                        isActive: store.projection.activeSessionId == sess.id,
                        isUnread: unreadSessionIds.contains(sess.id),
                        isStreaming: store.projection.isStreaming && store.projection.activeSessionId == sess.id,
                        needsApproval: sess.pendingApproval || pendingSessionIds.contains(sess.id),
                        activeRowBg: activeRowBg
                    )
                }
            }
        }
    }

    private var reviewQueueBody: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                Button {
                    store.projection.reviewRailOpen = false
                    store.dispatchIntent(["kind": "ade.setReviewRailOpen", "open": false])
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text(store.strings.text(.reviewBackToSidebar))
                            .font(.system(size: 12.5, weight: .medium))
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .frame(height: 28)
                    .background(
                        Color.primary.opacity(0.05),
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                    )
                }
                .buttonStyle(.plain)

                Spacer(minLength: 4)

                Text(store.strings.text(.reviewTitle))
                    .font(.system(size: 13, weight: .semibold))
            }
            .padding(.horizontal, 10)
            .padding(.top, 6)
            .padding(.bottom, 10)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    reviewAnnotationsSection
                    reviewApprovalsSection
                    reviewDiffsSection
                }
                .padding(.horizontal, 8)
                .padding(.bottom, 10)
            }
        }
    }

    private var batchSendForeground: Color {
        if colorScheme == .dark {
            return Color(red: 25 / 255, green: 24 / 255, blue: 22 / 255)
        }
        return Color(red: 248 / 255, green: 247 / 255, blue: 242 / 255)
    }

    private var reviewAnnotationsSection: some View {
        let items = store.projection.browserAnnotations
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(store.strings.text(.reviewAnnotationsSection).uppercased())
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.tertiary)
                Spacer()
                if !items.isEmpty {
                    Text("\(items.count)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                    Button {
                        store.dispatchIntent(["kind": "browser.clearAnnotations"])
                    } label: {
                        Text(store.strings.text(.reviewClearAnnotations))
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 8)

            if items.isEmpty {
                Text(store.strings.text(.reviewNoAnnotations))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
            } else {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text("\(index + 1)")
                                .font(.system(size: 10, weight: .bold).monospacedDigit())
                                .foregroundStyle(batchSendForeground)
                                .frame(minWidth: 16, minHeight: 16)
                                .padding(.horizontal, 4)
                                .background(brandAccent, in: Capsule())
                            Text(item.selector)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Button {
                                store.dispatchIntent([
                                    "kind": "browser.removeAnnotation",
                                    "id": item.id,
                                ])
                            } label: {
                                Image(systemName: "xmark")
                                    .font(.system(size: 9.5, weight: .semibold))
                                    .foregroundStyle(.tertiary)
                                    .frame(width: 18, height: 18)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                        Text(annotationNoteText(item))
                            .font(.system(size: 11.5))
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        Color.primary.opacity(0.05),
                        in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                    )
                }

                Button {
                    store.dispatchIntent(["kind": "browser.submitAnnotationsBatch"])
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "paperplane.fill")
                            .font(.system(size: 11))
                        Text(
                            store.strings.text(
                                .reviewSendAnnotationsBatch,
                                ["count": String(items.count)]
                            )
                        )
                        .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(batchSendForeground)
                    .frame(maxWidth: .infinity)
                    .frame(height: 30)
                    .background(
                        brandAccent,
                        in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                    )
                    .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                }
                .buttonStyle(.plain)
                .padding(.top, 2)
            }
        }
    }

    private func annotationNoteText(_ item: SolirChromeBrowserAnnotation) -> String {
        let trimmed = item.comment.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return trimmed
        }
        if !item.textExcerpt.isEmpty {
            return item.textExcerpt
        }
        return store.strings.text(.reviewAnnotationNoComment)
    }

    private var reviewApprovalsSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(store.strings.text(.reviewPendingApprovals).uppercased())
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
                Text(store.strings.text(.reviewNoApprovals))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
            } else {
                ForEach(pendingApprovals) { approval in
                    Button {
                        store.dispatchIntent(["kind": "approval.openModal", "approvalId": approval.id])
                    } label: {
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(spacing: 6) {
                                Image(systemName: "exclamationmark.shield.fill")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(.orange)
                                Text(approval.title)
                                    .font(.system(size: 12.5, weight: .medium))
                                    .lineLimit(1)
                                Spacer(minLength: 4)
                                if let risk = approval.riskLevel, !risk.isEmpty {
                                    Text(risk.uppercased())
                                        .font(.caption2.monospaced())
                                        .foregroundStyle(.orange)
                                }
                            }
                            Text(approval.action)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 7)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            Color.primary.opacity(0.05),
                            in: RoundedRectangle(cornerRadius: 9, style: .continuous)
                        )
                        .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var reviewDiffsSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(store.strings.text(.reviewChangedFiles).uppercased())
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.tertiary)
                Spacer()
                if !store.projection.diffs.isEmpty {
                    Text("\(store.projection.diffs.count)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 8)

            if store.projection.diffs.isEmpty {
                Text(store.strings.text(.reviewNoDiffs))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
            } else {
                ForEach(store.projection.diffs) { diff in
                    Button {
                        store.openDiffInCanvas(diff.path)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                            Text(diff.path)
                                .font(.system(size: 11.5, design: .monospaced))
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            Text("+\(diff.added)")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(.green)
                            Text("-\(diff.deleted)")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(.red)
                        }
                        .padding(.horizontal, 9)
                        .frame(height: 28)
                        .background(
                            Color.primary.opacity(0.04),
                            in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                        )
                        .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private var sidebarFooter: some View {
        let isSettingsActive = store.projection.activeTab == "settings"
        return HStack(spacing: 8) {
            Button {
                store.dispatchIntent(["kind": "ade.selectDestination", "destination": "settings"])
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 12))
                    Text(store.strings.text(.sidebarSettings))
                        .font(.system(size: 12.5, weight: footerWeight(isActive: isSettingsActive)))
                }
                .foregroundStyle(footerForeground(isActive: isSettingsActive))
                .padding(.horizontal, 8)
                .frame(height: 28)
                .background(
                    rowBackground(isActive: isSettingsActive, isHovered: false, activeBg: activeRowBg),
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            if !pendingApprovals.isEmpty {
                Button {
                    store.dispatchIntent(["kind": "ade.selectDestination", "destination": "review"])
                } label: {
                    HStack(spacing: 5) {
                        Circle()
                            .fill(Color.red)
                            .frame(width: 6, height: 6)
                        Text(
                            store.strings.countText(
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

    private func sessionsForProject(_ projectId: String) -> [SolirChromeSession] {
        let query = normalizedQuery
        let matched = store.projection.sessions.filter { sess in
            guard sess.projectId == projectId else {
                return false
            }
            if query.isEmpty {
                return true
            }
            return sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query)
        }
        return sortSessionsByRecency(matched)
    }

    private func sortSessionsByRecency(_ sessions: [SolirChromeSession]) -> [SolirChromeSession] {
        sessions.sorted { lhs, rhs in
            (lhs.updatedAt ?? "") > (rhs.updatedAt ?? "")
        }
    }

    private func destinationTitle(_ dest: String) -> String {
        switch dest {
        case "home":
            return store.strings.text(.adeDestHome)
        case "review":
            return store.strings.text(.adeDestReview)
        case "automation":
            return store.strings.text(.navAutomation)
        case "agents":
            return store.strings.text(.adeDestAgents)
        case "market":
            return store.strings.text(.navMarket)
        case "skills":
            return store.strings.text(.adeDestSkills)
        case "mcp":
            return store.strings.text(.adeDestMcp)
        default:
            return dest
        }
    }

    private func destinationIcon(_ dest: String) -> String {
        switch dest {
        case "home":
            return "house"
        case "review":
            return "checkmark.shield"
        case "automation":
            return "bolt.horizontal"
        case "agents":
            return "person.2"
        case "market":
            return "shippingbox"
        case "skills":
            return "sparkles"
        case "mcp":
            return "cpu"
        default:
            return "circle"
        }
    }

    private func badgeCountForDestination(_ dest: String) -> Int {
        if dest == "review" {
            return reviewBadgeCount
        }
        return 0
    }
}

private func rowBackground(isActive: Bool, isHovered: Bool, activeBg: Color) -> Color {
    if isActive {
        return activeBg
    }
    if isHovered {
        return Color.primary.opacity(0.05)
    }
    return Color.clear
}

private func rowWeight(isActive: Bool) -> Font.Weight {
    if isActive {
        return .semibold
    }
    return .regular
}

private func footerWeight(isActive: Bool) -> Font.Weight {
    if isActive {
        return .semibold
    }
    return .medium
}

private func footerForeground(isActive: Bool) -> Color {
    if isActive {
        return Color.primary
    }
    return Color.secondary
}

private func hoverOpacity(visible: Bool) -> Double {
    if visible {
        return 1.0
    }
    return 0.0
}

private struct SolirChromeDestinationRow: View {
    let title: String
    let icon: String
    let badgeCount: Int
    let isActive: Bool
    let activeRowBg: Color
    let brandAccent: Color
    let onTap: () -> Void
    @State private var isHovered = false

    private var iconColor: Color {
        if isActive {
            return brandAccent
        }
        return Color.secondary
    }

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 7) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(iconColor)
                    .frame(width: 16)
                Text(title)
                    .font(.system(size: 12.5, weight: rowWeight(isActive: isActive)))
                    .foregroundStyle(footerForeground(isActive: isActive))
                    .lineLimit(1)
                Spacer(minLength: 4)
                if badgeCount > 0 {
                    Text("\(badgeCount)")
                        .font(.system(size: 10.5, weight: .semibold).monospacedDigit())
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 1)
                        .background(Color.primary.opacity(0.08), in: Capsule())
                }
            }
            .padding(.horizontal, 9)
            .frame(height: 28)
            .background(
                rowBackground(isActive: isActive, isHovered: isHovered, activeBg: activeRowBg),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovered = hovering
        }
    }
}

private struct SolirChromePinnedTabRow: View {
    let tab: SolirChromeWorkspaceTab
    let isActive: Bool
    let activeRowBg: Color
    let onTap: () -> Void
    @State private var isHovered = false

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: 6) {
                Image(systemName: "pin.fill")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                Text(tab.title)
                    .font(.system(size: 12.5, weight: rowWeight(isActive: isActive)))
                    .foregroundStyle(footerForeground(isActive: isActive))
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(tab.kind)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 9)
            .frame(height: 28)
            .background(
                rowBackground(isActive: isActive, isHovered: isHovered, activeBg: activeRowBg),
                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hovering in
            isHovered = hovering
        }
    }
}

private struct SolirChromeProjectRow: View {
    let store: SolirMacChromeStore
    let proj: SolirChromeProject
    let worktrees: [SolirChromeWorktree]
    let isActive: Bool
    let activeRowBg: Color
    let brandAccent: Color
    @Binding var isWorktreePopoverOpen: Bool
    @State private var isHovered = false

    private var iconColor: Color {
        if isActive {
            return brandAccent
        }
        return Color.secondary
    }

    private var dirCount: Int {
        proj.dirs?.count ?? 1
    }

    private var dirsTooltip: String {
        if let dirs = proj.dirs, !dirs.isEmpty {
            return dirs.joined(separator: "\n")
        }
        return proj.dir
    }

    private var branchChipText: String {
        if worktrees.count > 1 {
            return "\(proj.branch) · \(worktrees.count)"
        }
        return proj.branch
    }

    var body: some View {
        HStack(spacing: 5) {
            Button {
                store.dispatchIntent(["kind": "project.select", "projectId": proj.id])
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "folder")
                        .font(.system(size: 12))
                        .foregroundStyle(iconColor)
                    Text(proj.name)
                        .font(.system(size: 12.5, weight: rowWeight(isActive: isActive)))
                        .foregroundStyle(footerForeground(isActive: isActive))
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if dirCount > 1 {
                Text("\(dirCount) \(store.strings.text(.sidebarDirsUnit))")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(.tertiary)
            }

            if proj.isGitRepo != false && !proj.branch.isEmpty {
                Button {
                    isWorktreePopoverOpen = true
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 9.5))
                        Text(branchChipText)
                            .font(.system(size: 10, design: .monospaced))
                            .lineLimit(1)
                    }
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06), in: Capsule())
                }
                .buttonStyle(.plain)
                .help(store.strings.text(.worktreeTitle))
                .popover(isPresented: $isWorktreePopoverOpen, arrowEdge: .trailing) {
                    SolirChromeWorktreePopover(
                        store: store,
                        project: proj,
                        worktrees: worktrees
                    )
                }
            }

            Button {
                store.dispatchIntent([
                    "kind": "session.create",
                    "title": store.strings.text(.sidebarNewChat),
                    "projectId": proj.id,
                ])
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 20, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(store.strings.text(.adeNewProjectSession))
            .opacity(hoverOpacity(visible: isHovered || isActive))
        }
        .padding(.horizontal, 9)
        .frame(height: 30)
        .background(
            rowBackground(isActive: isActive, isHovered: isHovered, activeBg: activeRowBg),
            in: RoundedRectangle(cornerRadius: 9, style: .continuous)
        )
        .help(dirsTooltip)
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.12)) {
                isHovered = hovering
            }
        }
        .contextMenu {
            Button(store.strings.text(.sidebarOpenProject)) {
                store.dispatchIntent(["kind": "project.select", "projectId": proj.id])
            }
            Button {
                store.dispatchIntent([
                    "kind": "session.create",
                    "title": store.strings.text(.sidebarNewChat),
                    "projectId": proj.id,
                ])
            } label: {
                Label(store.strings.text(.adeNewProjectSession), systemImage: "plus.bubble")
            }
            if proj.isGitRepo != false {
                Button {
                    isWorktreePopoverOpen = true
                } label: {
                    Label(store.strings.text(.worktreeTitle), systemImage: "arrow.triangle.branch")
                }
            }
            Button {
                store.dispatchIntent([
                    "kind": "project.setArchived",
                    "projectId": proj.id,
                    "archived": true,
                ])
            } label: {
                Label(store.strings.text(.sidebarArchiveProject), systemImage: "archivebox")
            }
            Divider()
            Button(role: .destructive) {
                store.dispatchIntent(["kind": "project.delete", "projectId": proj.id])
            } label: {
                Label(store.strings.text(.sidebarDeleteProject), systemImage: "trash")
            }
        }
    }
}

private struct SolirChromeSessionRow: View {
    let store: SolirMacChromeStore
    let sess: SolirChromeSession
    let indented: Bool
    let isActive: Bool
    let isUnread: Bool
    let isStreaming: Bool
    let needsApproval: Bool
    let activeRowBg: Color
    @State private var isHovered = false

    private var leadingPad: CGFloat {
        if indented {
            return 20
        }
        return 9
    }

    var body: some View {
        Button {
            store.dispatchIntent(["kind": "session.select", "sessionId": sess.id])
        } label: {
            HStack(spacing: 6) {
                if isUnread {
                    Circle()
                        .fill(Color.accentColor)
                        .frame(width: 6, height: 6)
                }
                if isStreaming {
                    ProgressView()
                        .controlSize(.mini)
                }
                Text(sess.title)
                    .lineLimit(1)
                    .font(.system(size: 12.5, weight: rowWeight(isActive: isActive)))
                    .foregroundStyle(footerForeground(isActive: isActive))
                Spacer(minLength: 4)
                if needsApproval {
                    Circle()
                        .fill(Color.orange)
                        .frame(width: 7, height: 7)
                }
                Text(sess.cli)
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundStyle(.tertiary)
                    .opacity(hoverOpacity(visible: !isHovered))
            }
            .padding(.leading, leadingPad)
            .padding(.trailing, 9)
            .frame(height: 30)
            .background(
                rowBackground(isActive: isActive, isHovered: isHovered, activeBg: activeRowBg),
                in: RoundedRectangle(cornerRadius: 9, style: .continuous)
            )
            .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
        .buttonStyle(.plain)
        .overlay(alignment: .trailing) {
            Button {
                store.dispatchIntent([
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
            .help(store.strings.text(.sidebarArchiveChat))
            .padding(.trailing, 5)
            .opacity(hoverOpacity(visible: isHovered))
            .allowsHitTesting(isHovered)
        }
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.12)) {
                isHovered = hovering
            }
        }
        .contextMenu {
            Button {
                store.dispatchIntent(["kind": "session.select", "sessionId": sess.id])
            } label: {
                Label(store.strings.text(.sidebarOpenChat), systemImage: "bubble.left")
            }
            Button {
                store.dispatchIntent([
                    "kind": "session.setArchived",
                    "sessionId": sess.id,
                    "archived": true,
                ])
            } label: {
                Label(store.strings.text(.sidebarArchiveChat), systemImage: "archivebox")
            }
            Divider()
            Button(role: .destructive) {
                store.dispatchIntent(["kind": "session.delete", "sessionId": sess.id])
            } label: {
                Label(store.strings.text(.sidebarDeleteChat), systemImage: "trash")
            }
        }
    }
}

private struct SolirChromeWorktreePopover: View {
    let store: SolirMacChromeStore
    let project: SolirChromeProject
    let worktrees: [SolirChromeWorktree]
    @State private var newName = ""
    @State private var newBranch = ""

    private var activePath: String {
        store.projection.activeWorktreePathByProjectId[project.id] ?? project.dir
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(store.strings.text(.worktreeTitle))
                    .font(.headline)
                Spacer()
                Button {
                    store.dispatchIntent(["kind": "worktree.list", "projectId": project.id])
                } label: {
                    Image(systemName: "arrow.clockwise")
                }
                .buttonStyle(.borderless)
                .help(store.strings.text(.worktreeRefresh))
            }

            if worktrees.isEmpty {
                Text(store.strings.text(.worktreeEmpty))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(worktrees) { wt in
                        worktreeRow(wt)
                    }
                }
            }

            Divider()

            VStack(spacing: 6) {
                TextField(store.strings.text(.worktreeNamePlaceholder), text: $newName)
                    .textFieldStyle(.roundedBorder)
                TextField(store.strings.text(.worktreeBranchPlaceholder), text: $newBranch)
                    .textFieldStyle(.roundedBorder)
                Button {
                    createWorktree()
                } label: {
                    Label(store.strings.text(.worktreeCreate), systemImage: "plus")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        }
        .padding(14)
        .frame(width: 280)
    }

    private func worktreeRow(_ wt: SolirChromeWorktree) -> some View {
        let isSelected = wt.path == activePath
        return HStack(spacing: 6) {
            Button {
                store.dispatchIntent([
                    "kind": "worktree.select",
                    "projectId": project.id,
                    "path": wt.path,
                ])
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.triangle.branch")
                        .foregroundStyle(selectedAccent(isSelected))
                    Text(worktreeDisplayLabel(wt))
                        .font(.caption.monospaced())
                        .lineLimit(1)
                    if wt.isMain {
                        Text(store.strings.text(.worktreeMainBadge))
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                    }
                    if wt.dirty {
                        Text(store.strings.text(.worktreeDirtyBadge))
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
                    store.dispatchIntent([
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
                .help(store.strings.text(.worktreeDelete))
            }
        }
    }

    private func selectedAccent(_ selected: Bool) -> Color {
        if selected {
            return Color.accentColor
        }
        return Color.secondary
    }

    private func worktreeDisplayLabel(_ wt: SolirChromeWorktree) -> String {
        if !wt.branch.isEmpty {
            return wt.branch
        }
        return wt.id
    }

    private func createWorktree() {
        let trimmedName = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else {
            return
        }
        var payload: [String: Any] = [
            "kind": "worktree.create",
            "projectId": project.id,
            "name": trimmedName,
        ]
        let trimmedBranch = newBranch.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedBranch.isEmpty {
            payload["branch"] = trimmedBranch
        }
        store.dispatchIntent(payload)
        newName = ""
        newBranch = ""
    }
}
