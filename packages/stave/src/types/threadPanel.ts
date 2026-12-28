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
