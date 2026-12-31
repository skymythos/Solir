import { matchesSession, matchesProject, type SidebarProjectGroup } from "./sidebarGroups";
import { projectMainSession } from "@solir/stave";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
export type { ProjectOverviewSection } from "@solir/stave";
export type ProjectOverviewViewMode = "kanban" | "grouped";

export function projectSessions(project: WorkspaceProject, sessions: readonly SessionSummary[]) {
  const mainSession = projectMainSession(project, sessions);
  const threads = sessions
    .filter((s) => !s.sideChat && s.projectId === project.id && s.id !== mainSession?.id)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { mainSession, threads };
}

export function partitionProjectSessionsForUi(
  proj: WorkspaceProject | undefined,
  sessions: readonly SessionSummary[],
  query = ""
): { mainSession: SessionSummary | undefined; threads: readonly SessionSummary[] } {
  if (!proj) {
    return { mainSession: undefined, threads: [] };
  }
  const { mainSession, threads } = projectSessions(proj, sessions);
  const matchProject = matchesProject(proj, query);
  return {
    mainSession,
    threads: threads.filter((s) => !s.archived && (matchProject || matchesSession(s, query))),
  };
}

export interface MainChatStatus {
  readonly isMainActive: boolean;
  readonly mainRunning: boolean;
  readonly mainUnreadCount: number;
  readonly mainPendingApproval: boolean;
}

export function projectPathHint(project: WorkspaceProject, groups: readonly SidebarProjectGroup[]) {
  const peers = groups.filter(
    ({ project: other }) => other.name === project.name && other.id !== project.id
  );
  if (!peers.length) return;
  const parts = project.dir.split("/").filter(Boolean);
  if (parts.at(-1) === project.name) parts.pop();
  for (let depth = 1; depth <= parts.length; depth++) {
    const suffix = parts.slice(-depth).join("/");
    if (
      !peers.some(
        ({ project: other }) =>
          other.dir.endsWith("/" + suffix + "/" + project.name) || other.dir.endsWith("/" + suffix)
      )
    )
      return suffix;
  }
  return project.dir;
}
