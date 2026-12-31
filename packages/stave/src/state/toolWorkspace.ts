import type { StaveState } from "./types";
import { isLocalSession, projectWorkspaceRoot } from "../types/threadPanel";

function toolOwner(state: StaveState) {
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  if (session?.workspaceId && !session.parentSessionId) return projectWorkspaceRoot(state, session);
  return session;
}

export function toolSession(state: StaveState) {
  const project = state.projects.find((p) => p.id === state.activeProjectId);
  if (!project || !isLocalSession(project)) return "";
  const owner = toolOwner(state);
  if (!owner?.baselineRevision || !owner.branch || !owner.worktreePath || !isLocalSession(owner))
    return "";
  if (owner.projectId !== project.id || owner.id === project.mainSessionId) return "";
  return owner.id;
}

export function terminalOwner(state: StaveState) {
  const owner = toolSession(state);
  if (owner === state.activeSessionId) return owner;
  return "";
}

export function toolWorkspace(state: StaveState) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  if (!session?.worktreePath || session.archived || session.projectId !== state.activeProjectId)
    return;
  return session.worktreePath;
}
