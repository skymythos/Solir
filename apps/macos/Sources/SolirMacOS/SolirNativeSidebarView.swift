import SwiftUI

struct SolirNativeSidebarView: View {
    @Bindable var registry: SolirNativeComponentRegistry
    @Binding var searchText: String
    @State private var worktreePopoverProjectId: String? = nil

    private var currentAdeMode: String {
        if registry.projection.adeMode == "code" {
            return "code"
        }
        return "chat"
    }

    private var isReviewRailOpen: Bool {
        registry.projection.reviewRailOpen == true
    }

    private var normalizedQuery: String {
        searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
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

    private var reviewBadgeCount: Int {
        pendingApprovals.count + registry.projection.diffs.count
    }

    private var pinnedDestinations: [String] {
        let configured = registry.projection.pinnedDestinations ?? []
        if !configured.isEmpty {
            return configured
        }
        return ["home", "review", "agents", "skills", "mcp", "settings"]
    }

    private var activeDestination: String {
        if let dest = registry.projection.activeDestination, !dest.isEmpty {
            return dest
        }
        return "home"
    }

    private var pinnedWorkspaceTabs: [SolirWorkspaceTabProjection] {
        let allTabs = registry.projection.workspaceTabs ?? []
        return allTabs.filter { tab in
            tab.pinned == true && tab.isPreview != true
        }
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

    private var adeModeBinding: Binding<String> {
        Binding(
            get: { currentAdeMode },
            set: { nextMode in
                registry.dispatchIntent(["kind": "ade.setMode", "mode": nextMode])
            }
        )
    }

    var body: some View {
        Group {
            if isReviewRailOpen {
                reviewQueueList
            } else {
                standardSidebarList
            }
        }
        .listStyle(.sidebar)
        .navigationSplitViewColumnWidth(min: 230, ideal: 268, max: 320)
    }

    private var standardSidebarList: some View {
        List {
            Section {
                Picker("", selection: adeModeBinding) {
                    Text(registry.i18n.t(.adeModeChat)).tag("chat")
                    Text(registry.i18n.t(.adeModeCode)).tag("code")
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .listRowSeparator(.hidden)
            }

            Section(registry.i18n.t(.adeDestinationsSection)) {
                ForEach(pinnedDestinations, id: \.self) { dest in
                    destinationRow(dest)
                }
            }

            if currentAdeMode == "chat" {
                Section {
                    quickChatsBody
                } header: {
                    Text(registry.i18n.t(.sidebarQuickChats))
                } footer: {
                    Text(registry.i18n.t(.adeChatModeHint))
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
            }

            if currentAdeMode == "code" {
                if !pinnedWorkspaceTabs.isEmpty {
                    Section(registry.i18n.t(.adePinnedSection)) {
                        ForEach(pinnedWorkspaceTabs) { tab in
                            pinnedTabRow(tab)
                        }
                    }
                }

                Section {
                    projectsTreeBody
                } header: {
                    HStack {
                        Text(registry.i18n.t(.sidebarWorkspaces))
                        Spacer()
                        Button {
                            registry.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
                        } label: {
                            Image(systemName: "plus")
                        }
                        .buttonStyle(.borderless)
                        .help(registry.i18n.t(.sidebarAddProjectAria))
                    }
                }

                Section(registry.i18n.t(.sidebarQuickChats)) {
                    quickChatsBody
                }
            }
        }
    }

    private var reviewQueueList: some View {
        List {
            Section {
                HStack {
                    Button {
                        registry.dispatchIntent(["kind": "ade.setReviewRailOpen", "open": false])
                    } label: {
                        Label(registry.i18n.t(.reviewBackToSidebar), systemImage: "chevron.left")
                    }
                    .buttonStyle(.borderless)
                    Spacer()
                    Text(registry.i18n.t(.reviewTitle))
                        .font(.headline)
                }
                .listRowSeparator(.hidden)
            }

            Section {
                if pendingApprovals.isEmpty {
                    Text(registry.i18n.t(.reviewNoApprovals))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(pendingApprovals) { approval in
                        reviewApprovalRow(approval)
                    }
                }
            } header: {
                HStack {
                    Text(registry.i18n.t(.reviewPendingApprovals))
                    Spacer()
                    if !pendingApprovals.isEmpty {
                        Text("\(pendingApprovals.count)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.orange)
                    }
                }
            }

            Section {
                if registry.projection.diffs.isEmpty {
                    Text(registry.i18n.t(.reviewNoDiffs))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(registry.projection.diffs) { diff in
                        reviewDiffRow(diff)
                    }
                }
            } header: {
                HStack {
                    Text(registry.i18n.t(.reviewChangedFiles))
                    Spacer()
                    if !registry.projection.diffs.isEmpty {
                        Text("\(registry.projection.diffs.count)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var quickChatsBody: some View {
        if quickChatSessions.isEmpty {
            Text(registry.i18n.t(.sidebarNoChatsYet))
                .font(.caption)
                .foregroundStyle(.secondary)
        } else {
            ForEach(quickChatSessions) { sess in
                sessionRow(sess, indented: false)
            }
        }
    }

    @ViewBuilder
    private var projectsTreeBody: some View {
        if visibleProjects.isEmpty {
            Button {
                registry.dispatchIntent(["kind": "ui.setNewProjectDialog", "open": true])
            } label: {
                Label(registry.i18n.t(.sidebarNoProjectsYet), systemImage: "folder.badge.plus")
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        } else {
            ForEach(visibleProjects) { proj in
                let projSessions = sessionsForProject(proj)
                let mainSess = resolveMainSession(for: proj, in: projSessions)
                projectHeaderRow(proj, mainSessionId: mainSess?.id, threadCount: max(0, projSessions.count - (mainSess == nil ? 0 : 1)))
                ForEach(projSessions) { sess in
                    sessionRow(sess, indented: true, isMainChat: sess.id == mainSess?.id)
                }
            }
        }
    }

    private func destinationRow(_ dest: String) -> some View {
        let isActive = activeDestination == dest
        let badgeValue = badgeCountForDestination(dest)
        return Button {
            registry.dispatchIntent(["kind": "ade.selectDestination", "destination": dest])
        } label: {
            Label(destinationTitle(dest), systemImage: destinationIcon(dest))
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .badge(badgeValue)
        .listRowBackground(selectionRowBackground(isActive: isActive))
    }

    private func pinnedTabRow(_ tab: SolirWorkspaceTabProjection) -> some View {
        let isActive = registry.projection.activeWorkspaceTabId == tab.id
        return Button {
            registry.dispatchIntent(["kind": "workspaceTab.select", "tabId": tab.id])
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "pin.fill")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                Text(tab.title)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text(tab.kind)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.tertiary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(selectionRowBackground(isActive: isActive))
    }

    private func projectHeaderRow(_ proj: SolirProjectProjection, mainSessionId: String?, threadCount: Int) -> some View {
        let isActive = registry.projection.activeProjectId == proj.id
        let projWorktrees = registry.projection.worktrees?[proj.id] ?? []
        let dirCount = proj.dirs?.count ?? 1
        let isPopoverOpen = Binding(
            get: { worktreePopoverProjectId == proj.id },
            set: { open in
                if open {
                    worktreePopoverProjectId = proj.id
                    registry.dispatchIntent(["kind": "worktree.list", "projectId": proj.id])
                    return
                }
                if worktreePopoverProjectId == proj.id {
                    worktreePopoverProjectId = nil
                }
            }
        )

        return HStack(spacing: 6) {
            Button {
                registry.dispatchIntent(["kind": "project.select", "projectId": proj.id])
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "folder")
                        .foregroundStyle(projectIconStyle(isActive: isActive))
                    Text(proj.name)
                        .fontWeight(rowFontWeight(isActive: isActive))
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if dirCount > 1 {
                Text("\(dirCount) \(registry.i18n.t(.sidebarDirsUnit))")
                    .font(.caption2.monospaced())
                    .foregroundStyle(.tertiary)
            }

            if proj.isGitRepo != false && !proj.branch.isEmpty {
                Button {
                    worktreePopoverProjectId = proj.id
                    registry.dispatchIntent(["kind": "worktree.list", "projectId": proj.id])
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.caption2)
                        Text(worktreeChipLabel(branch: proj.branch, count: projWorktrees.count))
                            .font(.caption2.monospaced())
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(Color.primary.opacity(0.06), in: Capsule())
                }
                .buttonStyle(.plain)
                .help(registry.i18n.t(.worktreeTitle))
                .popover(isPresented: isPopoverOpen, arrowEdge: .trailing) {
                    SolirWorktreePopoverContent(
                        registry: registry,
                        project: proj,
                        worktrees: projWorktrees
                    )
                }
            }

            Button {
                registry.dispatchIntent([
                    "kind": "session.create",
                    "title": "Thread #\(threadCount + 1)",
                    "projectId": proj.id,
                    "parentSessionId": mainSessionId ?? "",
                    "useWorktree": proj.isGitRepo != false,
                ])
            } label: {
                Image(systemName: "plus")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.borderless)
            .help(registry.i18n.t(.sidebarNewThread))
        }
        .help(projectDirsTooltip(proj))
        .listRowBackground(selectionRowBackground(isActive: isActive))
        .contextMenu {
            Button(registry.i18n.t(.sidebarOpenProject)) {
                registry.dispatchIntent(["kind": "project.select", "projectId": proj.id])
            }
            Button {
                registry.dispatchIntent([
                    "kind": "session.create",
                    "title": "Thread #\(threadCount + 1)",
                    "projectId": proj.id,
                    "parentSessionId": mainSessionId ?? "",
                    "useWorktree": proj.isGitRepo != false,
                ])
            } label: {
                Label(registry.i18n.t(.sidebarNewThread), systemImage: "plus.bubble")
            }
            if proj.isGitRepo != false {
                Button {
                    worktreePopoverProjectId = proj.id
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
    }

    private func sessionRow(_ sess: SolirSessionProjection, indented: Bool, isMainChat: Bool = false) -> some View {
        let isActive = sess.id == registry.projection.activeSessionId
        let isUnread = unreadSessionIds.contains(sess.id)
        let isStreaming = (sess.running == true) || (registry.projection.isStreaming && isActive)
        let needsApproval = sess.pendingApproval || pendingSessionIds.contains(sess.id)
        let isWorktree = sess.worktreeMode == "worktree"
        let leadingIndent = sessionIndent(indented: indented)

        return Button {
            registry.dispatchIntent(["kind": "session.select", "sessionId": sess.id])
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
                if isMainChat {
                    Image(systemName: "bubble.left.and.bubble.right")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                } else if isWorktree {
                    Image(systemName: "arrow.triangle.branch")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Text(isMainChat ? registry.i18n.t(.sidebarMainChat) : sess.title)
                    .fontWeight(rowFontWeight(isActive: isActive))
                    .lineLimit(1)
                Spacer(minLength: 4)
                if needsApproval {
                    Circle()
                        .fill(Color.orange)
                        .frame(width: 7, height: 7)
                }
                Text(sess.cli)
                    .font(.caption2.monospaced())
                    .foregroundStyle(.tertiary)
            }
            .padding(.leading, leadingIndent)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(selectionRowBackground(isActive: isActive))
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

    private func reviewApprovalRow(_ approval: SolirApprovalProjection) -> some View {
        Button {
            registry.dispatchIntent(["kind": "approval.openModal", "approvalId": approval.id])
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.shield.fill")
                        .foregroundStyle(.orange)
                    Text(approval.title)
                        .font(.callout.weight(.medium))
                        .lineLimit(1)
                    Spacer(minLength: 4)
                    if let risk = approval.riskLevel, !risk.isEmpty {
                        Text(risk.uppercased())
                            .font(.caption2.monospaced())
                            .foregroundStyle(.orange)
                    }
                }
                Text(approval.action)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func reviewDiffRow(_ diff: SolirDiffProjection) -> some View {
        Button {
            openDiffInCanvas(diff.path)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "doc.text")
                    .foregroundStyle(.secondary)
                Text(diff.path)
                    .font(.caption.monospaced())
                    .lineLimit(1)
                Spacer(minLength: 4)
                Text("+\(diff.added)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.green)
                Text("-\(diff.deleted)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.red)
            }
            .contentShape(Rectangle())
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

    private func resolveMainSession(for proj: SolirProjectProjection, in sessions: [SolirSessionProjection]) -> SolirSessionProjection? {
        if let mainId = proj.mainSessionId, !mainId.isEmpty,
           let matched = sessions.first(where: { $0.id == mainId }) {
            return matched
        }
        return sessions.first(where: { ($0.parentSessionId ?? "").isEmpty && $0.worktreeMode != "worktree" })
    }

    private func sessionsForProject(_ proj: SolirProjectProjection) -> [SolirSessionProjection] {
        let query = normalizedQuery
        let matched = registry.projection.sessions.filter { sess in
            guard sess.projectId == proj.id else { return false }
            if query.isEmpty { return true }
            return sess.title.lowercased().contains(query) || sess.cli.lowercased().contains(query)
        }
        let sorted = sortSessionsByRecency(matched)
        guard let main = resolveMainSession(for: proj, in: sorted) else {
            return sorted
        }
        return [main] + sorted.filter { $0.id != main.id }
    }

    private func sortSessionsByRecency(_ sessions: [SolirSessionProjection]) -> [SolirSessionProjection] {
        sessions.sorted { lhs, rhs in
            (lhs.updatedAt ?? "") > (rhs.updatedAt ?? "")
        }
    }

    private func destinationTitle(_ dest: String) -> String {
        switch dest {
        case "home":
            return registry.i18n.t(.adeDestHome)
        case "review":
            return registry.i18n.t(.adeDestReview)
        case "agents":
            return registry.i18n.t(.adeDestAgents)
        case "skills":
            return registry.i18n.t(.adeDestSkills)
        case "mcp":
            return registry.i18n.t(.adeDestMcp)
        case "settings":
            return registry.i18n.t(.sidebarSettings)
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
        case "agents":
            return "person.2"
        case "skills":
            return "sparkles"
        case "mcp":
            return "cpu"
        case "settings":
            return "gearshape"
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

    private func selectionRowBackground(isActive: Bool) -> Color {
        if isActive {
            return Color.accentColor.opacity(0.16)
        }
        return Color.clear
    }

    private func projectIconStyle(isActive: Bool) -> Color {
        if isActive {
            return Color.accentColor
        }
        return Color.secondary
    }

    private func rowFontWeight(isActive: Bool) -> Font.Weight {
        if isActive {
            return .semibold
        }
        return .regular
    }

    private func sessionIndent(indented: Bool) -> CGFloat {
        if indented {
            return 14
        }
        return 0
    }

    private func worktreeChipLabel(branch: String, count: Int) -> String {
        if count > 1 {
            return "\(branch) · \(count)"
        }
        return branch
    }

    private func projectDirsTooltip(_ proj: SolirProjectProjection) -> String {
        if let dirs = proj.dirs, !dirs.isEmpty {
            return dirs.joined(separator: "\n")
        }
        return proj.dir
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
