import { useMemo } from "react";
import { localProjectMain, projectThreads, type ProjectThread } from "@solir/stave";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { useSlice } from "../../primitives/StaveContext";

export function useProjectThreads(project?: WorkspaceProject, members?: readonly SessionSummary[]) {
  const main = useSlice((s) => {
    if (!project) return localProjectMain(s);
    return members?.find((item) => item.id === project.mainSessionId);
  });
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => members ?? s.sessions);
  const subagentsBySession = useSlice((s) => s.subagentsBySession);
  const projectConfig = useSlice((s) => s.projectConfig);
  const streamingBySession = useSlice((s) => s.streamingBySession);
  const stopBySession = useSlice((s) => s.stopBySession);
  const pendingUserInputBySession = useSlice((s) => s.pendingUserInputBySession);
  const approvalsById = useSlice((s) => s.approvalsById);
  return useMemo(() => {
    if (!main) return [];
    let owners = projects;
    if (project) owners = [project];
    return projectThreads({
      activeProjectId: main.projectId ?? null,
      activeSessionId: main.id,
      projects: owners,
      sessions,
      subagentsBySession,
      projectConfig,
      streamingBySession,
      stopBySession,
      pendingUserInputBySession,
      approvalsById,
    });
  }, [
    main,
    project,
    projects,
    sessions,
    subagentsBySession,
    projectConfig,
    streamingBySession,
    stopBySession,
    approvalsById,
    pendingUserInputBySession,
  ]);
}

export function threadListRows(rows: readonly ProjectThread[]) {
  const latest = new Map<string, ProjectThread>();
  for (const row of rows) {
    if (row.status !== "continued") latest.set(row.child?.id || row.id, row);
  }
  return Array.from(latest.values());
}
