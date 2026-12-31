import type { SessionSummary, WorkspaceProject, SubagentActivityItem } from "@solir/protocol";

import type { PrimaryTab } from "./workbench";

export type ProjectPane = "threads" | "overview" | "files";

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
  readonly defaults?: ThreadModel & { readonly toolId: string };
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

function localRoot(
  session: SessionSummary | undefined,
  projectId: string
): session is SessionSummary {
  return Boolean(
    session &&
    session.projectId === projectId &&
    !session.parentSessionId &&
    !session.sideChat &&
    !session.clusterId &&
    isLocalSession(session)
  );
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
