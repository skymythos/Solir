import SwiftUI

struct SolirMacChromeInspectorView: View {
    @Bindable var store: SolirMacChromeStore

    private var activeSession: SolirChromeSession? {
        store.projection.sessions.first { $0.id == store.projection.activeSessionId }
    }

    private var activeProject: SolirChromeProject? {
        guard let projectId = store.projection.activeProjectId else {
            return nil
        }
        return store.projection.projects.first { $0.id == projectId }
    }

    private var pendingApprovals: [SolirChromeApproval] {
        store.projection.approvals.filter { $0.status == "pending" }
    }

    private var activeWorktrees: [SolirChromeWorktree] {
        guard let projectId = store.projection.activeProjectId else {
            return []
        }
        return store.projection.worktrees[projectId] ?? []
    }

    private var activeWorktreePath: String {
        guard let projectId = store.projection.activeProjectId else {
            return ""
        }
        if let path = store.projection.activeWorktreePathByProjectId[projectId] {
            return path
        }
        return activeProject?.dir ?? ""
    }

    private var statusText: String {
        if store.projection.isStreaming {
            return store.strings.text(.inspectorStreaming)
        }
        return store.strings.text(.inspectorIdle)
    }

    private var modelDisplay: String {
        if !store.projection.selectedModel.isEmpty {
            return store.projection.selectedModel
        }
        return store.projection.selectedCli
    }

    var body: some View {
        List {
            Section(store.strings.text(.toolbarSessionOverview)) {
                if let session = activeSession {
                    LabeledContent(store.strings.text(.inspectorActiveSession), value: session.title)
                } else {
                    Text(store.strings.text(.inspectorNoActiveSession))
                        .foregroundStyle(.secondary)
                }

                LabeledContent(store.strings.text(.inspectorStatusLabel)) {
                    HStack(spacing: 6) {
                        if store.projection.isStreaming {
                            ProgressView()
                                .controlSize(.mini)
                        }
                        Text(statusText)
                    }
                }

                LabeledContent(store.strings.text(.inspectorCliLabel), value: store.projection.selectedCli)
                LabeledContent(store.strings.text(.inspectorModelLabel), value: modelDisplay)

                if let project = activeProject {
                    LabeledContent(
                        store.strings.text(.inspectorProjectLabel),
                        value: "\(project.name) (\(project.branch))"
                    )
                }
            }

            Section(store.strings.text(.inspectorQuickActions)) {
                Button {
                    openWorkbenchTab("diff")
                } label: {
                    Label(store.strings.text(.inspectorOpenDiff), systemImage: "doc.text.magnifyingglass")
                }
                .buttonStyle(.plain)

                Button {
                    openWorkbenchTab("files")
                } label: {
                    Label(store.strings.text(.inspectorOpenFiles), systemImage: "folder")
                }
                .buttonStyle(.plain)

                Button {
                    openWorkbenchTab("terminal")
                } label: {
                    Label(store.strings.text(.inspectorOpenTerminal), systemImage: "terminal")
                }
                .buttonStyle(.plain)

                Button {
                    openWorkbenchTab("browser")
                } label: {
                    Label(store.strings.text(.inspectorOpenBrowser), systemImage: "globe")
                }
                .buttonStyle(.plain)

                Button {
                    openSideChat()
                } label: {
                    Label(
                        store.strings.text(.inspectorOpenSideChat),
                        systemImage: "bubble.left.and.text.bubble.right"
                    )
                }
                .buttonStyle(.plain)
            }

            Section {
                if pendingApprovals.isEmpty {
                    Text(store.strings.text(.reviewNoApprovals))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(pendingApprovals) { approval in
                        inspectorApprovalRow(approval)
                    }
                }
            } header: {
                HStack {
                    Text(store.strings.text(.reviewPendingApprovals))
                    Spacer()
                    if !pendingApprovals.isEmpty {
                        Text(
                            store.strings.countText(
                                one: .sidebarPendingCountOne,
                                other: .sidebarPendingCountOther,
                                count: pendingApprovals.count
                            )
                        )
                        .font(.caption2)
                        .foregroundStyle(.orange)
                    }
                }
            }

            Section {
                if store.projection.diffs.isEmpty {
                    Text(store.strings.text(.reviewNoDiffs))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(store.projection.diffs) { diff in
                        inspectorDiffRow(diff)
                    }
                }
            } header: {
                HStack {
                    Text(store.strings.text(.reviewChangedFiles))
                    Spacer()
                    if !store.projection.diffs.isEmpty {
                        Text("\(store.projection.diffs.count)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                }
            }

            if let project = activeProject {
                Section {
                    if activeWorktrees.isEmpty {
                        Text(store.strings.text(.worktreeEmpty))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(activeWorktrees) { wt in
                            inspectorWorktreeRow(wt, projectId: project.id)
                        }
                    }
                } header: {
                    HStack {
                        Text(store.strings.text(.worktreeTitle))
                        Spacer()
                        Button {
                            store.dispatchIntent(["kind": "worktree.list", "projectId": project.id])
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .buttonStyle(.borderless)
                        .help(store.strings.text(.worktreeRefresh))
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .scrollContentBackground(.hidden)
    }

    private func inspectorApprovalRow(_ approval: SolirChromeApproval) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.shield.fill")
                    .foregroundStyle(.orange)
                Text(approval.title)
                    .font(.callout.weight(.medium))
                    .lineLimit(1)
            }
            Text(approval.action)
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
                .lineLimit(2)
            Button(store.strings.text(.approvalReviewButton)) {
                store.dispatchIntent(["kind": "approval.openModal", "approvalId": approval.id])
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
        }
        .padding(.vertical, 2)
    }

    private func inspectorDiffRow(_ diff: SolirChromeDiff) -> some View {
        Button {
            store.openDiffInCanvas(diff.path)
        } label: {
            HStack(spacing: 6) {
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

    private func inspectorWorktreeRow(_ wt: SolirChromeWorktree, projectId: String) -> some View {
        let isSelected = wt.path == activeWorktreePath
        return HStack(spacing: 6) {
            Button {
                store.dispatchIntent([
                    "kind": "worktree.select",
                    "projectId": projectId,
                    "path": wt.path,
                ])
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.triangle.branch")
                        .foregroundStyle(worktreeIconColor(isSelected: isSelected))
                    Text(worktreeName(wt))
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
                        "projectId": projectId,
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

    private func openWorkbenchTab(_ tab: String) {
        if store.projection.activeTab != "chat" {
            store.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        if store.projection.workspaceLayoutMode == "chat" {
            store.dispatchIntent(["kind": "workspace.setLayoutMode", "mode": "split"])
        }
        store.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": tab])
    }

    private func openSideChat() {
        if store.projection.activeTab != "chat" {
            store.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        store.dispatchIntent(["kind": "ui.toggleSideChat"])
    }

    private func worktreeIconColor(isSelected: Bool) -> Color {
        if isSelected {
            return Color.accentColor
        }
        return Color.secondary
    }

    private func worktreeName(_ wt: SolirChromeWorktree) -> String {
        if !wt.branch.isEmpty {
            return wt.branch
        }
        return wt.id
    }
}
