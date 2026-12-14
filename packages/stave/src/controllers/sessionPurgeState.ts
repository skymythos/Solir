import { pruneSessionBookmarks, type StaveState } from "../state/store";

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

function resolveProjectScopedItems<T>(
  activeChanged: boolean,
  nextProjectId: string | null,
  items: readonly T[]
): readonly T[] {
  if (!activeChanged || nextProjectId) return items;
  return [];
}

export function prunePurgedSessionState(
  prev: StaveState,
  deletedSet: ReadonlySet<string>,
  activePatch: {
    readonly activeSessionId: string;
    readonly activeProjectId: string | null;
    readonly activeChanged: boolean;
  }
): Partial<StaveState> {
  const remaining = prev.sessions.filter((s) => !deletedSet.has(s.id));
  const deadBlockIds = collectDeletedBlockIds(prev, deletedSet);

  return {
    sessions: remaining,
    activeSessionId: activePatch.activeSessionId,
    activeProjectId: activePatch.activeProjectId,
    isStreaming: Boolean(prev.streamingBySession[activePatch.activeSessionId]),
    diffs: resolveProjectScopedItems(
      activePatch.activeChanged,
      activePatch.activeProjectId,
      prev.diffs
    ),
    files: resolveProjectScopedItems(
      activePatch.activeChanged,
      activePatch.activeProjectId,
      prev.files
    ),
    blocksById: omitRecordKeys(prev.blocksById, deadBlockIds),
    blockIdsBySession: omitRecordKeys(prev.blockIdsBySession, deletedSet),
    blockDescriptorsBySession: omitRecordKeys(prev.blockDescriptorsBySession, deletedSet),
    bookmarkedBlockIdsBySession: pruneSessionBookmarks(
      prev.bookmarkedBlockIdsBySession,
      deletedSet
    ),
    loadedSessionIds: omitRecordKeys(prev.loadedSessionIds, deletedSet),
    loadingSessionIds: omitRecordKeys(prev.loadingSessionIds, deletedSet),
    sessionBlockLruOrder: prev.sessionBlockLruOrder.filter((id) => !deletedSet.has(id)),
    unreadBySession: omitRecordKeys(prev.unreadBySession, deletedSet),
    streamingBySession: omitRecordKeys(prev.streamingBySession, deletedSet),
    cliLockedBySession: omitRecordKeys(prev.cliLockedBySession, deletedSet),
    lastEpochBySession: omitRecordKeys(prev.lastEpochBySession, deletedSet),
    lastSeqBySession: omitRecordKeys(prev.lastSeqBySession, deletedSet),
    usageBySession: omitRecordKeys(prev.usageBySession, deletedSet),
    threadsBySession: omitRecordKeys(prev.threadsBySession, deletedSet),
    queuedBySession: omitRecordKeys(prev.queuedBySession, deletedSet),
    subagentsBySession: omitRecordKeys(prev.subagentsBySession, deletedSet),
    planGoalBySession: omitRecordKeys(prev.planGoalBySession, deletedSet),
  };
}
