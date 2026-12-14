import type { StreamBlock } from "@solir/protocol";
import type { StaveState } from "./types";

export const MAX_HYDRATED_PASSIVE_SESSIONS = 5;

export interface SessionHydrationPatch {
  readonly blockIdsBySession: Readonly<Record<string, readonly string[]>>;
  readonly blocksById: Readonly<Record<string, StreamBlock>>;
  readonly loadedSessionIds: Readonly<Record<string, true>>;
  readonly sessionBlockLruOrder: readonly string[];
}

function hasStreamingBlock(state: StaveState, sessionId: string): boolean {
  const ids = state.blockIdsBySession[sessionId];
  if (!ids) return false;
  return ids.some((id) => Boolean(state.blocksById[id]?.streaming));
}

export function collectActiveSetSessionIds(
  state: StaveState,
  extraActiveSessionId?: string
): Set<string> {
  const active = new Set<string>();
  if (state.activeSessionId) active.add(state.activeSessionId);
  if (extraActiveSessionId) active.add(extraActiveSessionId);
  for (const tab of state.workspaceTabs) {
    if (!tab.sessionId) continue;
    if (tab.pinned || tab.id === state.activeWorkspaceTabId) {
      active.add(tab.sessionId);
    }
  }
  for (const sessionId of Object.keys(state.blockIdsBySession)) {
    if (hasStreamingBlock(state, sessionId)) {
      active.add(sessionId);
    }
  }
  return active;
}

export function touchLruOrder(order: readonly string[], sessionId: string): readonly string[] {
  if (!sessionId) return order;
  const filtered = order.filter((id) => id !== sessionId);
  return [...filtered, sessionId];
}

function removeSessionBlocks(
  sessionId: string,
  blockIdsBySession: Record<string, readonly string[]>,
  blocksById: Record<string, StreamBlock>,
  loadedSessionIds: Record<string, true>
): void {
  const evictedIds = blockIdsBySession[sessionId] ?? [];
  delete blockIdsBySession[sessionId];
  delete loadedSessionIds[sessionId];
  for (const blockId of evictedIds) {
    delete blocksById[blockId];
  }
}

export function evictPassiveSessionBlocks(
  state: StaveState,
  touchedSessionId?: string
): SessionHydrationPatch {
  const activeSet = collectActiveSetSessionIds(state, touchedSessionId);
  let nextOrder = state.sessionBlockLruOrder;
  if (touchedSessionId && state.loadedSessionIds[touchedSessionId]) {
    nextOrder = touchLruOrder(nextOrder, touchedSessionId);
  }
  const passiveIds = nextOrder.filter(
    (id) => !activeSet.has(id) && Boolean(state.loadedSessionIds[id])
  );
  const excess = passiveIds.length - MAX_HYDRATED_PASSIVE_SESSIONS;
  if (excess <= 0) {
    return {
      blockIdsBySession: state.blockIdsBySession,
      blocksById: state.blocksById,
      loadedSessionIds: state.loadedSessionIds,
      sessionBlockLruOrder: nextOrder,
    };
  }
  const evictTargets = new Set(passiveIds.slice(0, excess));
  const nextBlockIds = { ...state.blockIdsBySession };
  const nextBlocks = { ...state.blocksById };
  const nextLoaded = { ...state.loadedSessionIds };
  for (const sid of evictTargets) {
    removeSessionBlocks(sid, nextBlockIds, nextBlocks, nextLoaded);
  }
  return {
    blockIdsBySession: nextBlockIds,
    blocksById: nextBlocks,
    loadedSessionIds: nextLoaded,
    sessionBlockLruOrder: nextOrder.filter((id) => !evictTargets.has(id)),
  };
}

export function evictSessionBlocksPatch(
  state: StaveState,
  sessionId: string,
  revertedSeq?: number
): Partial<StaveState> {
  const nextBlockIds = { ...state.blockIdsBySession };
  const nextBlocks = { ...state.blocksById };
  const nextLoaded = { ...state.loadedSessionIds };
  removeSessionBlocks(sessionId, nextBlockIds, nextBlocks, nextLoaded);
  for (const [id, block] of Object.entries(nextBlocks)) {
    if (block.sessionId === sessionId) {
      delete nextBlocks[id];
    }
  }
  const nextLastSeq = { ...state.lastSeqBySession };
  if (revertedSeq !== undefined && revertedSeq >= 0) {
    nextLastSeq[sessionId] = revertedSeq;
  } else {
    delete nextLastSeq[sessionId];
  }
  return {
    blockIdsBySession: nextBlockIds,
    blocksById: nextBlocks,
    loadedSessionIds: nextLoaded,
    sessionBlockLruOrder: state.sessionBlockLruOrder.filter((id) => id !== sessionId),
    lastSeqBySession: nextLastSeq,
  };
}
