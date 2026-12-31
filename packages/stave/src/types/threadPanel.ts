import type {
  ApprovalItem,
  SessionSummary,
  WorkspaceProject,
  SubagentActivityItem,
} from "@solir/protocol";

import type { PrimaryTab } from "./workbench";

export type ProjectPane = "threads" | "overview" | "files" | "scheduled";

export interface ThreadModel {
  readonly model: string;
  readonly effort: string;
}

export interface ThreadChoice extends ThreadModel {
  readonly note: string;
}

export interface ProjectThreadView {
  readonly pane: ProjectPane;
  readonly selectedId: string;
  readonly selectedStarts?: readonly string[];
  readonly choices: Readonly<Record<string, ThreadChoice>>;
}

export interface ProjectLocation {
  readonly activeProjectId: string | null;
  readonly activeSessionId: string;
  readonly projects: readonly WorkspaceProject[];
  readonly sessions: readonly SessionSummary[];
}

interface ThreadPanel extends ProjectLocation {
  readonly activeTab: PrimaryTab;
  readonly projectThreads: ProjectThreadView;
  readonly summaryOpen?: boolean;
  readonly subagentsBySession: Readonly<Record<string, readonly SubagentActivityItem[]>>;
}

export function projectMainSession(
  project: WorkspaceProject,
  sessions: readonly SessionSummary[]
): SessionSummary | undefined {
  return sessions.find(
    (s) => s.id === project.mainSessionId && s.projectId === project.id && !s.archived
  );
}

export function isLocalSession(
  item: Pick<SessionSummary, "executionEnv" | "sshHostId" | "archived">
) {
  return !item.archived && (!item.executionEnv || item.executionEnv === "local") && !item.sshHostId;
}

function localWorkspaceSession(
  session: SessionSummary | undefined,
  projectId: string | null
): session is SessionSummary {
  return Boolean(
    session &&
    session.projectId === projectId &&
    !session.sideChat &&
    !session.clusterId &&
    isLocalSession(session)
  );
}

function localRoot(
  session: SessionSummary | undefined,
  projectId: string
): session is SessionSummary {
  return localWorkspaceSession(session, projectId) && !session.parentSessionId;
}

function validRoot(root: SessionSummary, project: WorkspaceProject) {
  if (root.id === project.mainSessionId) {
    return (
      !root.workspaceId &&
      !root.worktreePath &&
      root.worktreeMode !== "linked" &&
      root.worktreeMode !== "worktree"
    );
  }
  return Boolean(
    root.workspaceId === root.id &&
    root.worktreeMode === "worktree" &&
    root.worktreePath &&
    root.branch
  );
}

function workspaceOwner(state: ProjectLocation, session: SessionSummary) {
  if (!session.workspaceId || session.workspaceId === session.id) return session;
  if (session.worktreeMode !== "linked" || session.worktreePath || session.branch) return;
  return state.sessions.find((s) => s.id === session.workspaceId);
}

export function projectWorkspaceRoot(
  state: ProjectLocation,
  session = state.sessions.find((s) => s.id === state.activeSessionId)
) {
  const project = state.projects.find((p) => p.id === state.activeProjectId);
  if (!project?.dir || project.clusterId || !isLocalSession(project)) return;
  if (!localRoot(session, project.id)) return;
  const root = workspaceOwner(state, session);
  if (!localRoot(root, project.id) || !validRoot(root, project)) return;
  return root;
}

export function projectWorkspaceLocation(state: ProjectLocation) {
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  if (!localWorkspaceSession(session, state.activeProjectId)) return;
  if (!session.parentSessionId) return projectWorkspaceRoot(state, session);
  if (!session.workspaceId) return;
  const parent = state.sessions.find((s) => s.id === session.parentSessionId);
  if (!parent) return;
  const root = projectWorkspaceRoot(state, parent);
  if (root && root === workspaceOwner(state, session)) return root;
}

export function localProjectMain(state: ProjectLocation) {
  if (!state.activeProjectId || !state.activeSessionId) return;
  const project = state.projects.find((p) => p.id === state.activeProjectId);
  if (!project || !isLocalSession(project) || project.mainSessionId !== state.activeSessionId)
    return;
  const main = projectMainSession(project, state.sessions);
  if (main && isLocalSession(main) && !main.sideChat && !main.parentSessionId) return main;
}

export function projectChild(state: ProjectLocation, id: string) {
  if (!id || !localProjectMain(state)) return;
  return state.sessions.find(
    (s) =>
      s.id === id &&
      s.parentSessionId === state.activeSessionId &&
      s.projectId === state.activeProjectId &&
      !s.sideChat &&
      isLocalSession(s)
  );
}

export function visibleProjectThreadId(state: ThreadPanel) {
  const view = state.projectThreads;
  if (
    state.activeTab !== "chat" ||
    !state.summaryOpen ||
    view?.pane !== "threads" ||
    !view.selectedId
  )
    return;
  const tasks = state.subagentsBySession[state.activeSessionId];
  const child = tasks?.find((task) => task.id === view.selectedId)?.childSessionId;
  return projectChild(state, child || view.selectedId)?.id;
}

interface ProjectSelection {
  readonly projectId: string | null;
  readonly reveal?: { readonly viewKey: string; readonly threadId: string };
}

export function projectDestination(
  state: ProjectLocation & { readonly sessionViewKey: string },
  intent: ProjectSelection
) {
  const project = state.projects.find((p) => p.id === intent.projectId);
  if (!project || project.archived) return;
  const main = projectMainSession(project, state.sessions);
  const activeSessionId = main?.id ?? "";
  const next = { ...state, activeProjectId: project.id, activeSessionId };
  if (intent.reveal && !validSelection(next, intent.reveal)) return;
  return { project, main, activeSessionId };
}

function validSelection(
  state: ProjectLocation & { readonly sessionViewKey: string },
  reveal: NonNullable<ProjectSelection["reveal"]>
) {
  if (reveal.viewKey !== state.sessionViewKey || !localProjectMain(state)) return false;
  return !reveal.threadId || Boolean(projectChild(state, reveal.threadId));
}

export function projectSelectionPanel(
  selected: ProjectLocation & {
    readonly capabilities: { readonly viewportClass: string };
    readonly projectThreads: ProjectThreadView;
  },
  intent: ProjectSelection
) {
  if (!intent.reveal && !showProjectList(selected)) return;
  const selectedId = intent.reveal?.threadId ?? "";
  return {
    workspaceLayoutMode: "chat",
    summaryOpen: true,
    projectThreads: { ...selected.projectThreads, pane: "threads", selectedId },
  } as const;
}

export function showProjectList(
  state: ProjectLocation & { readonly capabilities: { readonly viewportClass: string } }
) {
  return state.capabilities.viewportClass === "wide" && Boolean(localProjectMain(state));
}

export function currentSessionApproval(
  child: SessionSummary,
  item: ApprovalItem,
  expectedRun?: string
) {
  if (child.archived || !item.sessionId || item.sessionId !== child.id) return false;
  if (item.status !== "pending" || (item.projectId && item.projectId !== child.projectId))
    return false;
  return requestMatchesRun(child, item, child.latestRun?.runId || expectedRun);
}

function requestMatchesRun(child: SessionSummary, item: ApprovalItem, run?: string) {
  if (child.parentSessionId && item.id === item.taskId) return false;
  return !run || item.taskId === run || item.id === item.taskId;
}

export type ThreadResolution = string | { readonly runId: string; readonly reopenedAt: number };
export type ThreadResolutions = Readonly<Record<string, ThreadResolution>>;

function legacyResolution(value: string) {
  if (value === "" || value.trim()) return value;
}

function resolution(value: unknown): ThreadResolution | undefined {
  if (typeof value === "string") return legacyResolution(value);
  if (!value || typeof value !== "object" || !("runId" in value) || !("reopenedAt" in value))
    return;
  const { runId, reopenedAt } = value;
  if (typeof runId !== "string" || typeof reopenedAt !== "number") return;
  if (Number.isSafeInteger(reopenedAt) && reopenedAt > 0) return { runId, reopenedAt };
}

export function parseResolvedThreads(raw: unknown): ThreadResolutions | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const runs = new Map<string, ThreadResolution>();
  for (const [id, value] of Object.entries(raw)) {
    const mark = resolution(value);
    if (id.trim() && mark !== undefined) runs.set(id, mark);
  }
  if (runs.size) return Object.fromEntries(runs);
}
