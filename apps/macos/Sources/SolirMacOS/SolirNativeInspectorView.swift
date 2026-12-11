import SwiftUI

struct SolirNativeInspectorView: View {
    @Bindable var registry: SolirNativeComponentRegistry

    private var activeSession: SolirSessionProjection? {
        registry.projection.sessions.first { $0.id == registry.projection.activeSessionId }
    }

    private var activeProject: SolirProjectProjection? {
        guard let projectId = registry.projection.activeProjectId else { return nil }
        return registry.projection.projects.first { $0.id == projectId }
    }

    private var pendingApprovals: [SolirApprovalProjection] {
        registry.projection.approvals.filter { $0.status == "pending" }
    }

    private var activeWorktrees: [SolirWorktreeProjection] {
        guard let projectId = registry.projection.activeProjectId else { return [] }
        return registry.projection.worktrees?[projectId] ?? []
    }

    private var activeWorktreePath: String {
        guard let projectId = registry.projection.activeProjectId else { return "" }
        if let path = registry.projection.activeWorktreePathByProjectId?[projectId] {
            return path
        }
        return activeProject?.dir ?? ""
    }

    private var statusText: String {
        if registry.projection.isStreaming {
            return registry.i18n.t(.inspectorStreaming)
        }
        return registry.i18n.t(.inspectorIdle)
    }

    private var modelDisplay: String {
        if !registry.projection.selectedModel.isEmpty {
            return registry.projection.selectedModel
        }
        return registry.projection.selectedCli
    }

    var body: some View {
        List {
            Section(registry.i18n.t(.toolbarSessionOverview)) {
                if let session = activeSession {
                    LabeledContent(registry.i18n.t(.inspectorActiveSession), value: session.title)
                } else {
                    Text(registry.i18n.t(.inspectorNoActiveSession))
                        .foregroundStyle(.secondary)
                }

                LabeledContent(registry.i18n.t(.inspectorStatusLabel)) {
                    HStack(spacing: 6) {
                        if registry.projection.isStreaming {
                            ProgressView()
                                .controlSize(.mini)
                        }
                        Text(statusText)
                    }
                }

                LabeledContent(registry.i18n.t(.inspectorCliLabel), value: registry.projection.selectedCli)
                LabeledContent(registry.i18n.t(.inspectorModelLabel), value: modelDisplay)

                if let project = activeProject {
                    LabeledContent(registry.i18n.t(.inspectorProjectLabel), value: "\(project.name) (\(project.branch))")
                }
            }

            Section(registry.i18n.t(.inspectorQuickActions)) {
                Button {
                    openWorkbenchTab("diff")
                } label: {
                    Label(registry.i18n.t(.inspectorOpenDiff), systemImage: "doc.text.magnifyingglass")
                }
                .buttonStyle(.plain)

                Button {
                    openWorkbenchTab("files")
                } label: {
                    Label(registry.i18n.t(.inspectorOpenFiles), systemImage: "folder")
                }
                .buttonStyle(.plain)

                Button {
                    openWorkbenchTab("terminal")
                } label: {
                    Label(registry.i18n.t(.inspectorOpenTerminal), systemImage: "terminal")
                }
                .buttonStyle(.plain)

                Button {
                    openSideChat()
                } label: {
                    Label(registry.i18n.t(.inspectorOpenSideChat), systemImage: "bubble.left.and.text.bubble.right")
                }
                .buttonStyle(.plain)
            }

            Section {
                if pendingApprovals.isEmpty {
                    Text(registry.i18n.t(.reviewNoApprovals))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(pendingApprovals) { approval in
                        inspectorApprovalRow(approval)
                    }
                }
            } header: {
                HStack {
                    Text(registry.i18n.t(.reviewPendingApprovals))
                    Spacer()
                    if !pendingApprovals.isEmpty {
                        Text(
                            registry.i18n.tCount(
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
                if registry.projection.diffs.isEmpty {
                    Text(registry.i18n.t(.reviewNoDiffs))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(registry.projection.diffs) { diff in
                        inspectorDiffRow(diff)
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

            if let project = activeProject {
                Section {
                    if activeWorktrees.isEmpty {
                        Text(registry.i18n.t(.worktreeEmpty))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(activeWorktrees) { wt in
                            inspectorWorktreeRow(wt, projectId: project.id)
                        }
                    }
                } header: {
                    HStack {
                        Text(registry.i18n.t(.worktreeTitle))
                        Spacer()
                        Button {
                            registry.dispatchIntent(["kind": "worktree.list", "projectId": project.id])
                        } label: {
                            Image(systemName: "arrow.clockwise")
                        }
                        .buttonStyle(.borderless)
                        .help(registry.i18n.t(.worktreeRefresh))
                    }
                }
            }
        }
        .listStyle(.sidebar)
        .inspectorColumnWidth(min: 260, ideal: 300, max: 380)
    }

    private func inspectorApprovalRow(_ approval: SolirApprovalProjection) -> some View {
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
            Button(registry.i18n.t(.approvalReviewButton)) {
                registry.dispatchIntent(["kind": "approval.openModal", "approvalId": approval.id])
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
        }
        .padding(.vertical, 2)
    }

    private func inspectorDiffRow(_ diff: SolirDiffProjection) -> some View {
        Button {
            openDiffFile(diff.path)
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

    private func inspectorWorktreeRow(_ wt: SolirWorktreeProjection, projectId: String) -> some View {
        let isSelected = wt.path == activeWorktreePath
        return HStack(spacing: 6) {
            Button {
                registry.dispatchIntent([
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
                        "projectId": projectId,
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

    private func openWorkbenchTab(_ tab: String) {
        if registry.projection.activeTab != "chat" {
            registry.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        if registry.projection.workspaceLayoutMode == "chat" || registry.projection.workspaceLayoutMode == nil {
            registry.dispatchIntent(["kind": "workspace.setLayoutMode", "mode": "split"])
        }
        registry.dispatchIntent(["kind": "ui.setWorkbenchTab", "tab": tab])
    }

    private func openSideChat() {
        if registry.projection.activeTab != "chat" {
            registry.dispatchIntent(["kind": "nav.setTab", "tab": "chat"])
        }
        registry.dispatchIntent(["kind": "ui.toggleSideChat"])
    }

    private func openDiffFile(_ path: String) {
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
        if let activeProjectId = registry.projection.activeProjectId {
            tabPayload["projectId"] = activeProjectId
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

    private func worktreeIconColor(isSelected: Bool) -> Color {
        if isSelected {
            return Color.accentColor
        }
        return Color.secondary
    }

    private func worktreeName(_ wt: SolirWorktreeProjection) -> String {
        if !wt.branch.isEmpty {
            return wt.branch
        }
        return wt.id
    }
}
