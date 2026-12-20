import type { HostShellProjection } from "@solir/native-spec";
import {
  deriveSessionContextUsage,
  deriveSessionOverview,
  isSessionCliLocked,
  type StaveState,
} from "@solir/stave";

function buildCatalogProjection(state: StaveState) {
  const overview = deriveSessionOverview(state);
  return {
    clis: state.clis.map((c) => ({
      id: c.id,
      name: c.name,
      found: c.found,
      defaultModel: c.defaultModel,
      models: c.models,
      defaultEffort: c.defaultEffort,
      effortLevels: c.effortLevels,
      modelEffortLevels: c.modelEffortLevels,
    })),
    skills: state.skills.map((sk) => ({
      id: sk.id,
      name: sk.name,
      desc: sk.desc,
      source: sk.source,
      enabled: sk.enabled,
    })),
    mcpServers: state.mcpServers.map((m) => ({
      id: m.id,
      name: m.name,
      sourceType: m.sourceType,
      command: m.command,
      url: m.url,
      enabled: m.enabled,
      source: m.source,
    })),
    sessionThreads: overview.threads.map((th) => ({
      id: th.id,
      title: th.title,
      cli: th.cli,
      employeeName: th.employeeName,
      status: th.status,
      added: th.added,
      deleted: th.deleted,
    })),
    sessionMcpCount: overview.mcpUsage.length,
    sessionMcpError: overview.mcpUsage.some((entry) => entry.hasError),
  };
}

function buildAdeProjection(state: StaveState) {
  const worktrees: Record<
    string,
    Array<{
      id: string;
      projectId: string;
      path: string;
      branch: string;
      headSha: string;
      isMain: boolean;
      dirty: boolean;
    }>
  > = {};
  for (const [projectId, items] of Object.entries(state.worktreesByProjectId)) {
    worktrees[projectId] = items.map((wt) => ({
      id: wt.id,
      projectId: wt.projectId,
      path: wt.path,
      branch: wt.branch,
      headSha: wt.headSha,
      isMain: wt.isMain,
      dirty: wt.dirty,
    }));
  }
  const unreadSessionIds: string[] = [];
  for (const [sessionId, count] of Object.entries(state.unreadBySession)) {
    if (count > 0) unreadSessionIds.push(sessionId);
  }
  return {
    reviewRailOpen: state.reviewRailOpen,
    workspaceLayoutMode: state.workspaceLayoutMode,
    workspaceTabs: state.workspaceTabs.map((tab) => ({
      id: tab.id,
      kind: tab.kind,
      targetId: tab.targetId,
      initialUrl: tab.initialUrl,
    })),
    activeWorkspaceTabId: state.activeWorkspaceTabId,
    worktrees,
    activeWorktreePathByProjectId: { ...state.activeWorktreePathByProjectId },
    unreadSessionIds,
  };
}

export function buildHostProjection(state: StaveState): HostShellProjection {
  return {
    activeTab: state.activeTab,
    activeSessionId: state.activeSessionId,
    activeProjectId: state.activeProjectId,
    selectedCli: state.selectedCli,
    cliLocked: isSessionCliLocked(state),
    selectedModel: state.selectedModel,
    selectedEffort: state.selectedEffort,
    contextUsage: deriveSessionContextUsage(state),
    composerDraftSeed: state.composerDraft,
    sessionViewKey: state.sessionViewKey,
    composerDraftNonce: state.composerDraftNonce,
    composerQuote: state.composerQuote,
    composerAttachments: [...state.composerAttachments],
    composerMountedSkills: [...state.composerMountedSkills],
    composerMountedMcps: [...state.composerMountedMcps],
    themePreference: state.themePreference,
    locale: state.resolvedLocale,
    runtimeMode: state.runtimeMode,
    workbenchOpen: state.workbenchOpen,
    activeApprovalModalId: state.activeApprovalModalId,
    hasWebModalOpen:
      state.spotlightOpen ||
      state.newProjectDialogOpen ||
      state.employeeEditorOpen ||
      state.automationEditorOpen ||
      state.browserCookieDialogOpen,
    isStreaming: state.isStreaming,
    ...buildAdeProjection(state),
    sessions: state.sessions
      .filter((s) => !s.archived)
      .map((s) => ({
        id: s.id,
        title: s.title,
        cli: s.cli,
        projectId: s.projectId,
        updatedAt: s.updatedAt,
        pendingApproval: s.pendingApproval,
        parentSessionId: s.parentSessionId,
        worktreePath: s.worktreePath,
        branch: s.branch,
        worktreeMode: s.worktreeMode,
        running: Boolean(state.streamingBySession[s.id]),
      })),
    projects: state.projects
      .filter((p) => !p.archived)
      .map((p) => ({
        id: p.id,
        name: p.name,
        dir: p.dir,
        dirs: p.dirs,
        branch: p.branch,
        mainSessionId: p.mainSessionId,
        isGitRepo: p.isGitRepo,
      })),
    approvals: Object.values(state.approvalsById).map((a) => ({
      id: a.id,
      taskId: a.taskId,
      sessionId: a.sessionId,
      title: a.title,
      action: a.action,
      impactScope: a.impactScope,
      channel: a.channel,
      riskLevel: a.riskLevel,
      status: a.status,
    })),
    diffs: state.diffs.map((d) => ({ path: d.path, added: d.added, deleted: d.deleted })),
    ...buildCatalogProjection(state),
  };
}
