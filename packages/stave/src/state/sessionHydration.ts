import type { BlockStructuralDescriptor, StreamBlock } from "@solir/protocol";
import type { StaveState } from "./types";
import { visibleSideChatId } from "./sessionView";

export const MAX_HYDRATED_PASSIVE_SESSIONS = 5;

export interface SessionHydrationPatch {
  readonly blockIdsBySession: Readonly<Record<string, readonly string[]>>;
  readonly blockDescriptorsBySession: Readonly<
    Record<string, readonly BlockStructuralDescriptor[]>
  >;
  readonly blocksById: Readonly<Record<string, StreamBlock>>;
  readonly loadedSessionIds: Readonly<Record<string, true>>;
  readonly historyBySession: StaveState["historyBySession"];
  readonly loadingSessionIds: StaveState["loadingSessionIds"];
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
  const side = visibleSideChatId(state);
  if (side) active.add(side);
  if (extraActiveSessionId) active.add(extraActiveSessionId);
  for (const session of state.sessions) {
    if (session.pinned && !session.archived) active.add(session.id);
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

interface SessionBlockDraft {
  readonly blockIdsBySession: Record<string, readonly string[]>;
  readonly blockDescriptorsBySession: Record<string, readonly BlockStructuralDescriptor[]>;
  readonly blocksById: Record<string, StreamBlock>;
  readonly loadedSessionIds: Record<string, true>;
  readonly historyBySession: Record<string, StaveState["historyBySession"][string]>;
  readonly loadingSessionIds: Record<string, true>;
}

function removeSessionBlocks(sessionId: string, draft: SessionBlockDraft): void {
  const evictedIds = draft.blockIdsBySession[sessionId] ?? [];
  delete draft.blockIdsBySession[sessionId];
  delete draft.blockDescriptorsBySession[sessionId];
  delete draft.loadedSessionIds[sessionId];
  delete draft.historyBySession[sessionId];
  delete draft.loadingSessionIds[sessionId];
  for (const blockId of evictedIds) {
    delete draft.blocksById[blockId];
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
      blockDescriptorsBySession: state.blockDescriptorsBySession,
      blocksById: state.blocksById,
      loadedSessionIds: state.loadedSessionIds,
      historyBySession: state.historyBySession,
      loadingSessionIds: state.loadingSessionIds,
      sessionBlockLruOrder: nextOrder,
    };
  }
  const evictTargets = new Set(passiveIds.slice(0, excess));
  const draft: SessionBlockDraft = {
    blockIdsBySession: { ...state.blockIdsBySession },
    blockDescriptorsBySession: { ...state.blockDescriptorsBySession },
    blocksById: { ...state.blocksById },
    loadedSessionIds: { ...state.loadedSessionIds },
    historyBySession: { ...state.historyBySession },
    loadingSessionIds: { ...state.loadingSessionIds },
  };
  for (const sid of evictTargets) {
    removeSessionBlocks(sid, draft);
  }
  return {
    blockIdsBySession: draft.blockIdsBySession,
    blockDescriptorsBySession: draft.blockDescriptorsBySession,
    blocksById: draft.blocksById,
    loadedSessionIds: draft.loadedSessionIds,
    historyBySession: draft.historyBySession,
    loadingSessionIds: draft.loadingSessionIds,
    sessionBlockLruOrder: nextOrder.filter((id) => !evictTargets.has(id)),
  };
}

export function evictSessionBlocksPatch(
  state: StaveState,
  sessionId: string,
  revertedSeq?: number
): Partial<StaveState> {
  const draft: SessionBlockDraft = {
    blockIdsBySession: { ...state.blockIdsBySession },
    blockDescriptorsBySession: { ...state.blockDescriptorsBySession },
    blocksById: { ...state.blocksById },
    loadedSessionIds: { ...state.loadedSessionIds },
    historyBySession: { ...state.historyBySession },
    loadingSessionIds: { ...state.loadingSessionIds },
  };
  removeSessionBlocks(sessionId, draft);
  for (const [id, block] of Object.entries(draft.blocksById)) {
    if (block.sessionId === sessionId) {
      delete draft.blocksById[id];
    }
  }
  const nextLastSeq = { ...state.lastSeqBySession };
  if (revertedSeq !== undefined && revertedSeq >= 0) {
    nextLastSeq[sessionId] = revertedSeq;
  } else {
    delete nextLastSeq[sessionId];
  }
  return {
    blockIdsBySession: draft.blockIdsBySession,
    blockDescriptorsBySession: draft.blockDescriptorsBySession,
    blocksById: draft.blocksById,
    loadedSessionIds: draft.loadedSessionIds,
    historyBySession: draft.historyBySession,
    loadingSessionIds: draft.loadingSessionIds,
    sessionBlockLruOrder: state.sessionBlockLruOrder.filter((id) => id !== sessionId),
    lastSeqBySession: nextLastSeq,
  };
}
