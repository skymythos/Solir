import {
  ClefOp,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  type StreamBlock,
  type LoadSessionBlocksResponse,
} from "@solir/protocol";
import { mapStreamBlock } from "../clef/mappers";
import { assertInv08StateSafety } from "../state/causalEnvelope";
import {
  evictPassiveSessionBlocks,
  evictSessionBlocksPatch,
  touchLruOrder,
} from "../state/sessionHydration";
import { rebuildSessionBlockDescriptors } from "../state/blockDescriptors";
import type { StaveState } from "../state/types";
import { ClefRpcError } from "../clef/errors";
import { showErrorToast, type ControllerContext } from "./types";
import { reconcileUserBlock } from "./userBlockReconcile";

const DEFAULT_LAZY_BLOCK_LIMIT = 100;

function clearLoadingSession(
  loading: Readonly<Record<string, true>>,
  sessionId: string
): Readonly<Record<string, true>> {
  if (!loading[sessionId]) return loading;
  const next = { ...loading };
  delete next[sessionId];
  return next;
}

type HistoryPage = StaveState["historyBySession"][string];

function pageEpoch(state: StaveState, id: string) {
  return state.sessions.find((item) => item.id === id)?.epoch ?? 0;
}

function allowed(prev: StaveState, sessionId: string) {
  return (
    sessionId && prev.connected && prev.runtimeMode === "live" && !prev.loadingSessionIds[sessionId]
  );
}
function pageRequest(prev: StaveState, sessionId: string, older: boolean): HistoryPage | undefined {
  const page = prev.historyBySession[sessionId];
  if (older && !page?.cursor) return;
  let cursor = 0;
  if (older) cursor = page?.cursor ?? 0;
  return { cursor, epoch: page?.epoch || pageEpoch(prev, sessionId) };
}

export async function loadSessionBlocks(
  ctx: ControllerContext,
  sessionId: string,
  force = false,
  older = false
): Promise<void> {
  const prev = ctx.store.getState();
  if (!allowed(prev, sessionId)) return;
  if (!older && !force && prev.loadedSessionIds[sessionId]) return;
  const request = pageRequest(prev, sessionId, older);
  if (!request) return;
  ctx.store.setState((s) => ({
    loadingSessionIds: { ...s.loadingSessionIds, [sessionId]: true },
    historyBySession: { ...s.historyBySession, [sessionId]: request },
  }));
  try {
    await fetchPage(ctx, sessionId, request);
  } catch (error) {
    return pageFailure(ctx, sessionId, request, error);
  }
}

function pageFailure(
  ctx: ControllerContext,
  sessionId: string,
  request: HistoryPage,
  error: unknown
) {
  if (ctx.store.getState().historyBySession[sessionId] !== request) return;
  if (error instanceof ClefRpcError && error.reason === "HISTORY_CHANGED" && request.cursor) {
    ctx.store.setState((state) => evictSessionBlocksPatch(state, sessionId));
    return loadSessionBlocks(ctx, sessionId, true);
  }
  ctx.store.setState((s) => ({
    loadingSessionIds: clearLoadingSession(s.loadingSessionIds, sessionId),
    historyBySession: { ...s.historyBySession, [sessionId]: { ...request, failed: true } },
  }));
  showErrorToast(ctx, error, ctx.i18n.t("web:history.loadFailed"));
}

function validatePage(
  res: LoadSessionBlocksResponse,
  sessionId: string,
  request: HistoryPage,
  cursor: number
) {
  if (
    (res.sessionId && res.sessionId !== sessionId) ||
    (res.hasMore && (!cursor || (request.cursor > 0 && cursor >= request.cursor)))
  )
    throw new Error("Invalid history page");
}
function mapPage(res: LoadSessionBlocksResponse, sessionId: string) {
  const mapped = res.blocks.map(mapStreamBlock);
  for (const block of mapped) {
    if (block.sessionId !== sessionId) throw new Error("Mismatched history");
    assertInv08StateSafety(block);
  }
  return mapped;
}
function pageInput(request: HistoryPage, sessionId: string) {
  return {
    sessionId,
    beforeSeq: BigInt(request.cursor),
    expectedEpoch: BigInt((request.cursor && request.epoch) || 0),
    limit: DEFAULT_LAZY_BLOCK_LIMIT,
  };
}
async function fetchPage(ctx: ControllerContext, sessionId: string, request: HistoryPage) {
  const res = await ctx.clef.call({
    op: ClefOp.SESSION_LOAD_BLOCKS,
    reqSchema: LoadSessionBlocksRequestSchema,
    reqInit: pageInput(request, sessionId),
    resSchema: LoadSessionBlocksResponseSchema,
  });
  const current = ctx.store.getState();
  if (current.historyBySession[sessionId] !== request) return;
  const epoch = Number(res.epoch) || request.epoch;
  const cursor = Number(res.nextBeforeSeq) || 0;
  validatePage(res, sessionId, request, cursor);
  if (epoch && epoch < pageEpoch(current, sessionId)) {
    ctx.store.setState((s) => evictSessionBlocksPatch(s, sessionId));
    return;
  }
  const mapped = mapPage(res, sessionId);
  const next: HistoryPage = { cursor: (res.hasMore && cursor) || 0, epoch };
  ctx.store.setState((s) => commitPage(s, res, mapped, { sessionId, epoch, request, next }));
  for (const blk of mapped) {
    if (blk.kind === "a2ui")
      ctx.a2uiHub.ingestBlock(blk, (sid, sha) => ctx.clef.readBlob(sid, sha));
  }
}

function commitPage(
  s: StaveState,
  res: LoadSessionBlocksResponse,
  mapped: StreamBlock[],
  page: { sessionId: string; epoch: number; request: HistoryPage; next: HistoryPage }
) {
  const { sessionId, epoch, request, next } = page;
  const latest = Number(res.latestSeq);

  let base = s;
  if (epoch > request.epoch && request.epoch)
    base = { ...s, ...evictSessionBlocksPatch(s, sessionId) };
  const hydrated = applyHydratedBlocks(base, sessionId, mapped, latest);
  const sessions = base.sessions.map((item) => {
    if (item.id !== sessionId || !res.revision || (item.epoch === epoch && item.lastSeq > latest))
      return item;
    return { ...item, epoch, lastSeq: latest, revision: res.revision };
  });
  return {
    ...hydrated,
    sessions,
    historyBySession: { ...hydrated.historyBySession, [sessionId]: next },
    loadingSessionIds: clearLoadingSession(base.loadingSessionIds, sessionId),
  };
}

function applyHydratedBlocks(
  state: StaveState,
  sessionId: string,
  blocks: readonly StreamBlock[],
  latestSeq: number
): Partial<StaveState> {
  const existingIds = state.blockIdsBySession[sessionId] ?? [];
  const nextBlocksById = { ...state.blocksById };
  const next = new Set<string>();
  for (const incoming of blocks) {
    const { block, optimisticId } = reconcileUserBlock(nextBlocksById, incoming);
    if (optimisticId) delete nextBlocksById[optimisticId];
    nextBlocksById[block.id] = block;
    next.add(block.id);
  }
  for (const id of existingIds) {
    if (nextBlocksById[id]) next.add(id);
  }
  const nextIds = [...next].toSorted(
    (a, b) =>
      (nextBlocksById[a]?.meta?.eventSeq || Number.MAX_SAFE_INTEGER) -
      (nextBlocksById[b]?.meta?.eventSeq || Number.MAX_SAFE_INTEGER)
  );
  const intermediate: StaveState = {
    ...state,
    blocksById: nextBlocksById,
    blockIdsBySession: { ...state.blockIdsBySession, [sessionId]: nextIds },
    blockDescriptorsBySession: rebuildSessionBlockDescriptors(
      state.blockDescriptorsBySession,
      sessionId,
      nextIds,
      nextBlocksById
    ),
    loadedSessionIds: { ...state.loadedSessionIds, [sessionId]: true },
    sessionBlockLruOrder: touchLruOrder(state.sessionBlockLruOrder, sessionId),
  };
  const evicted = evictPassiveSessionBlocks(intermediate, sessionId);
  return {
    ...evicted,
    lastSeqBySession: {
      ...state.lastSeqBySession,
      [sessionId]: Math.max(state.lastSeqBySession[sessionId] ?? 0, latestSeq),
    },
  };
}
