import type { SessionSummary, WorkspaceProject, WorkspaceRemoval } from "@solir/protocol";
import { availableSession } from "../state/projectSessions";
import { pruneSessionBookmarks } from "../state/sessionBookmarks";
import type { StaveState } from "../state/types";

function omitRecordKeys<T>(
  record: Readonly<Record<string, T>>,
  deletedSet: ReadonlySet<string>
): Readonly<Record<string, T>> {
  const next: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!deletedSet.has(key)) {
      next[key] = value;
    }
  }
  return next;
}

function collectDeletedBlockIds(
  prev: StaveState,
  deletedSet: ReadonlySet<string>
): ReadonlySet<string> {
  const blockIds = new Set<string>();
  for (const sid of deletedSet) {
    const ids = prev.blockIdsBySession[sid];
    if (!ids) continue;
    for (const id of ids) {
      blockIds.add(id);
    }
  }
  for (const [id, block] of Object.entries(prev.blocksById)) {
    if (deletedSet.has(block.sessionId)) {
      blockIds.add(id);
    }
  }
  return blockIds;
}

function fallbackSelection(
  prev: StaveState,
  sessions: StaveState["sessions"],
  projects: StaveState["projects"]
): Partial<StaveState> {
  const preferredId = projects.find((p) => p.id === prev.activeProjectId)?.mainSessionId;
  const target = availableSession(sessions, projects, preferredId);
  const activeSessionId = target?.id ?? "";
  return {
    activeSessionId,
    activeProjectId: target?.projectId ?? null,
    sidebarPinnedSessionId: null,
    isStreaming: Boolean(prev.streamingBySession[activeSessionId]),
  };
}

export function sessionUpdated(prev: StaveState, updated: SessionSummary): Partial<StaveState> {
  const old = prev.sessions.find((x) => x.id === updated.id);
  let head = updated;
  if (old && (old.goalVersion ?? 0) > (updated.goalVersion ?? 0))
    head = { ...updated, goal: old.goal, goalVersion: old.goalVersion };
  const sessions = [head, ...prev.sessions.filter((s) => s.id !== updated.id)];
  if (!updated.archived || updated.id !== prev.activeSessionId) return { sessions };
  return { sessions, ...fallbackSelection(prev, sessions, prev.projects) };
}

export function projectUpdated(prev: StaveState, updated: WorkspaceProject): Partial<StaveState> {
  const projects = [updated, ...prev.projects.filter((p) => p.id !== updated.id)];
  if (!updated.archived || updated.id !== prev.activeProjectId) return { projects };
  return { projects, ...fallbackSelection(prev, prev.sessions, projects) };
}

function removeProjectState(prev: StaveState, id: string): Partial<StaveState> {
  const key = new Set([id]);
  return {
    worktreesByProjectId: omitRecordKeys(prev.worktreesByProjectId, key),
    activeWorktreePathByProjectId: omitRecordKeys(prev.activeWorktreePathByProjectId, key),
    projectMemoryByProjectId: omitRecordKeys(prev.projectMemoryByProjectId, key),
    projectArtifactsByProjectId: omitRecordKeys(prev.projectArtifactsByProjectId, key),
    dagByProjectId: omitRecordKeys(prev.dagByProjectId, key),
    reviewNotesByProjectId: omitRecordKeys(prev.reviewNotesByProjectId, key),
  };
}

function remainingThreads(prev: StaveState, ids: ReadonlySet<string>) {
  const result: Record<string, StaveState["threadsBySession"][string]> = {};
  for (const [id, threads] of Object.entries(prev.threadsBySession)) {
    if (!ids.has(id)) result[id] = threads.filter((th) => !ids.has(th.id));
  }
  return result;
}

function pruneSessionData(prev: StaveState, deletedSet: ReadonlySet<string>): Partial<StaveState> {
  const deadBlockIds = collectDeletedBlockIds(prev, deletedSet);
  return {
    closedThreadTabs: prev.closedThreadTabs.filter((id) => !deletedSet.has(id)),
    rateLimitHitBySession: omitRecordKeys(prev.rateLimitHitBySession, deletedSet),
    pendingUserInputBySession: omitRecordKeys(prev.pendingUserInputBySession, deletedSet),
    stopBySession: omitRecordKeys(prev.stopBySession, deletedSet),
    blocksById: omitRecordKeys(prev.blocksById, deadBlockIds),
    blockIdsBySession: omitRecordKeys(prev.blockIdsBySession, deletedSet),
    blockDescriptorsBySession: omitRecordKeys(prev.blockDescriptorsBySession, deletedSet),
    bookmarkedBlockIdsBySession: pruneSessionBookmarks(
      prev.bookmarkedBlockIdsBySession,
      deletedSet
    ),
    loadedSessionIds: omitRecordKeys(prev.loadedSessionIds, deletedSet),
    loadingSessionIds: omitRecordKeys(prev.loadingSessionIds, deletedSet),
    processesBySession: omitRecordKeys(prev.processesBySession, deletedSet),
    resourcesBySession: omitRecordKeys(prev.resourcesBySession, deletedSet),
    findBySession: omitRecordKeys(prev.findBySession, deletedSet),
    historyActions: omitRecordKeys(prev.historyActions, deletedSet),
    historyBySession: omitRecordKeys(prev.historyBySession, deletedSet),
    sessionBlockLruOrder: prev.sessionBlockLruOrder.filter((id) => !deletedSet.has(id)),
    unreadBySession: omitRecordKeys(prev.unreadBySession, deletedSet),
    pendingReceipts: omitRecordKeys(prev.pendingReceipts, deletedSet),
    streamingBySession: omitRecordKeys(prev.streamingBySession, deletedSet),
    lastEpochBySession: omitRecordKeys(prev.lastEpochBySession, deletedSet),
    lastSeqBySession: omitRecordKeys(prev.lastSeqBySession, deletedSet),
    usageBySession: omitRecordKeys(prev.usageBySession, deletedSet),
    threadsBySession: remainingThreads(prev, deletedSet),
    queuedBySession: omitRecordKeys(prev.queuedBySession, deletedSet),
    subagentsBySession: omitRecordKeys(prev.subagentsBySession, deletedSet),
    planGoalBySession: omitRecordKeys(prev.planGoalBySession, deletedSet),
  };
}

export function applyWorkspaceRemoval(
  prev: StaveState,
  { deletedSessionIds, deletedProjectId }: WorkspaceRemoval
): Partial<StaveState> {
  const ids = new Set(deletedSessionIds);
  let projects = prev.projects;
  if (deletedProjectId) {
    projects = prev.projects.filter((p) => p.id !== deletedProjectId);
  }
  for (const s of prev.sessions) {
    if (deletedProjectId && s.projectId === deletedProjectId) ids.add(s.id);
  }
  const sessions = prev.sessions.filter((s) => !ids.has(s.id));
  if (ids.size === 0 && !deletedProjectId) return prev;
  const relocate = ids.has(prev.activeSessionId) || prev.activeProjectId === deletedProjectId;
  return {
    sessions,
    projects,
    ...pruneSessionData(prev, ids),
    ...(deletedProjectId && removeProjectState(prev, deletedProjectId)),
    ...(relocate && fallbackSelection(prev, sessions, projects)),
  };
}
