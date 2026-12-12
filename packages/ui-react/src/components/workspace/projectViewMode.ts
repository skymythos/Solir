import { useSyncExternalStore } from "react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";

export type ProjectOverviewSection = "threads" | "memory" | "artifacts" | "dag";
export type ProjectOverviewViewMode = "kanban" | "grouped";

interface ProjectViewSnapshot {
  readonly tasksOverviewOpen: boolean;
  readonly overviewSection: ProjectOverviewSection;
  readonly overviewViewMode: ProjectOverviewViewMode;
  readonly closedThreadTabs: readonly string[];
}

let currentSnapshot: ProjectViewSnapshot = {
  tasksOverviewOpen: false,
  overviewSection: "threads",
  overviewViewMode: "kanban",
  closedThreadTabs: [],
};

const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) {
    fn();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ProjectViewSnapshot {
  return currentSnapshot;
}

export function useProjectViewSnapshot(): ProjectViewSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function setProjectTasksOverviewOpen(open: boolean): void {
  if (currentSnapshot.tasksOverviewOpen === open) return;
  currentSnapshot = {
    ...currentSnapshot,
    tasksOverviewOpen: open,
  };
  emit();
}

export function setProjectOverviewSection(section: ProjectOverviewSection): void {
  currentSnapshot = {
    ...currentSnapshot,
    tasksOverviewOpen: true,
    overviewSection: section,
  };
  emit();
}

export function setProjectOverviewViewMode(mode: ProjectOverviewViewMode): void {
  if (currentSnapshot.overviewViewMode === mode) return;
  currentSnapshot = {
    ...currentSnapshot,
    overviewViewMode: mode,
  };
  emit();
}

export function openThreadInProjectTabs(threadId: string): void {
  currentSnapshot = {
    ...currentSnapshot,
    tasksOverviewOpen: false,
    closedThreadTabs: currentSnapshot.closedThreadTabs.filter((id) => id !== threadId),
  };
  emit();
}

export function dismissThreadInProjectTabs(threadId: string): void {
  if (currentSnapshot.closedThreadTabs.includes(threadId)) return;
  currentSnapshot = {
    ...currentSnapshot,
    tasksOverviewOpen: false,
    closedThreadTabs: [...currentSnapshot.closedThreadTabs, threadId],
  };
  emit();
}

export function partitionProjectSessionsForUi(
  proj: WorkspaceProject | undefined,
  sessions: readonly SessionSummary[],
  query = ""
): { mainSession: SessionSummary | undefined; threads: readonly SessionSummary[] } {
  if (!proj) {
    return { mainSession: undefined, threads: [] };
  }
  const projSessions = sessions.filter((s) => !s.archived && s.projectId === proj.id);
  let mainSession: SessionSummary | undefined;
  if (proj.mainSessionId) {
    mainSession = projSessions.find((s) => s.id === proj.mainSessionId);
  }
  if (!mainSession) {
    mainSession = projSessions.find((s) => !s.parentSessionId && s.worktreeMode !== "worktree");
  }
  const threads = projSessions
    .filter(
      (s) =>
        s.id !== mainSession?.id &&
        (!query || s.title.toLowerCase().includes(query) || s.cli.toLowerCase().includes(query))
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { mainSession, threads };
}

export interface MainChatStatus {
  readonly isMainActive: boolean;
  readonly mainRunning: boolean;
  readonly mainUnreadCount: number;
  readonly mainPendingApproval: boolean;
}

function collectProjectPendingApproval(
  mainSession: SessionSummary | undefined,
  threads: readonly SessionSummary[],
  approvalsById: Readonly<Record<string, { status: string; sessionId?: string }>>
): boolean {
  if (mainSession?.pendingApproval) return true;
  if (threads.some((th) => th.pendingApproval)) return true;
  const projectSessionIds = new Set<string>(threads.map((th) => th.id));
  if (mainSession?.id) projectSessionIds.add(mainSession.id);
  return Object.values(approvalsById).some(
    (a) => a.status === "pending" && a.sessionId !== undefined && projectSessionIds.has(a.sessionId)
  );
}

export function resolveMainChatStatus(input: {
  readonly isProjectActive: boolean;
  readonly activeSessionId: string;
  readonly mainSession: SessionSummary | undefined;
  readonly threads?: readonly SessionSummary[];
  readonly streamingBySession: Readonly<Record<string, boolean>>;
  readonly unreadBySession: Readonly<Record<string, number>>;
  readonly approvalsById: Readonly<Record<string, { status: string; sessionId?: string }>>;
}): MainChatStatus {
  const mainId = input.mainSession?.id ?? "";
  const isMainFocused = !input.activeSessionId || input.activeSessionId === mainId;
  return {
    isMainActive: input.isProjectActive && isMainFocused,
    mainRunning: Boolean(mainId && input.streamingBySession[mainId]),
    mainUnreadCount: input.unreadBySession[mainId] ?? 0,
    mainPendingApproval: collectProjectPendingApproval(
      input.mainSession,
      input.threads ?? [],
      input.approvalsById
    ),
  };
}
