import { matchesSession, matchesProject } from "../sidebarGroups";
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
