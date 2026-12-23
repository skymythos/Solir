import type { StaveState } from "./types";
function isRemote(value?: { executionEnv?: string; sshHostId?: string }) {
  return Boolean(value?.sshHostId || (value?.executionEnv && value.executionEnv !== "local"));
}

function localProject(state: StaveState, sessionId: string) {
  const project = state.projects.find((p) => p.id === state.activeProjectId);
  return (
    !!project && !isRemote(project) && !project.archived && project.mainSessionId !== sessionId
  );
}

export function toolSession(state: StaveState) {
  const current = state.sessions.find((s) => s.id === state.activeSessionId);
  if (!current?.baselineRevision || !current.branch || !toolWorkspace(state)) return "";
  if (!isRemote(current) && localProject(state, current.id)) return current.id;
  return "";
}

export function toolWorkspace(state: StaveState) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  if (!session?.worktreePath || session.archived || session.projectId !== state.activeProjectId)
    return;
  return session.worktreePath;
}
