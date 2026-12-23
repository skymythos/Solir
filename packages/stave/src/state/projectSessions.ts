import type { StaveState } from "./types";
import type { ViewStorage } from "./viewTypes";
import { removePanel } from "./panelStorage";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";

export function projectMainSession(
  project: WorkspaceProject,
  sessions: readonly SessionSummary[]
): SessionSummary | undefined {
  return sessions.find(
    (s) => s.id === project.mainSessionId && s.projectId === project.id && !s.archived
  );
}

export function linkedWorkspaceSource(sessions: readonly SessionSummary[], link: SessionSummary) {
  const seen = new Set([link.id]);
  let parentId = link.parentSessionId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const source = sessions.find((item) => item.id === parentId);
    if (
      !source ||
      source.archived ||
      source.projectId !== link.projectId ||
      source.sshHostId ||
      source.executionEnv === "remote"
    )
      return;
    if (source.worktreeMode !== "linked") return source;
    parentId = source.parentSessionId;
  }
}

export function availableSession(
  sessions: readonly SessionSummary[],
  projects: readonly WorkspaceProject[],
  preferredId?: string
) {
  const visible = new Set(projects.filter((p) => !p.archived).map((p) => p.id));
  const candidates = sessions.filter(
    (s) => !s.sideChat && !s.archived && (!s.projectId || visible.has(s.projectId))
  );
  return candidates.find((s) => s.id === preferredId) ?? candidates[0];
}

export function sessionViewKey(
  session: SessionSummary | undefined,
  project: WorkspaceProject | undefined,
  sessionId: string,
  projectId: string | null
): string {
  const location = session ?? project;
  return JSON.stringify([
    location?.executionEnv ?? "local",
    location?.clusterId,
    location?.remoteWorkspaceId,
    project?.dir,
    projectId,
    sessionId,
  ]);
}

export function currentSessionViewKey(state: StaveState): string {
  const { activeSessionId, activeProjectId } = state;
  return sessionViewKey(
    state.sessions.find((s) => s.id === activeSessionId),
    state.projects.find((p) => p.id === activeProjectId),
    activeSessionId,
    activeProjectId
  );
}

export function panelKeyForSession(
  session: SessionSummary,
  projects: ReadonlyMap<string, WorkspaceProject>
) {
  const project = projects.get(session.projectId ?? "");
  if (session.archived || (session.projectId && (!project || project.archived))) return null;
  return sessionViewKey(session, project, session.id, session.projectId ?? null);
}

export function pruneRemovedViews(
  prev: StaveState,
  next: StaveState,
  storage?: ViewStorage
): StaveState {
  const ids = new Set(next.sessions.map((s) => s.id));
  const backgroundViews = new Map(next.backgroundViews);
  for (const [key, view] of backgroundViews) {
    if (view.activeSessionId && !ids.has(view.activeSessionId)) backgroundViews.delete(key);
  }
  if (storage) {
    const projects = new Map(prev.projects.map((p) => [p.id, p]));
    for (const s of prev.sessions.filter((session) => !ids.has(session.id))) {
      removePanel(
        storage,
        sessionViewKey(s, projects.get(s.projectId ?? ""), s.id, s.projectId ?? null)
      );
    }
  }
  return { ...next, backgroundViews };
}
