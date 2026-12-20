import {
  ClefOp,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  type StreamBlock,
} from "@solir/protocol";
import { mapStreamBlock } from "../clef/mappers";
import {
  assertInv08StateSafety,
  evictPassiveSessionBlocks,
  rebuildSessionBlockDescriptors,
  touchLruOrder,
  type StaveState,
} from "../state/store";
import { runWithErrorToast, type ControllerContext } from "./types";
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

async function fetchAndHydrateSessionBlocks(
  ctx: ControllerContext,
  sessionId: string
): Promise<void> {
  ctx.store.setState((s) => ({
    loadingSessionIds: { ...s.loadingSessionIds, [sessionId]: true },
  }));
  try {
    await runWithErrorToast(ctx, "Failed to load session history", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.SESSION_LOAD_BLOCKS,
        reqSchema: LoadSessionBlocksRequestSchema,
        reqInit: {
          sessionId,
          beforeSeq: 0n,
          limit: DEFAULT_LAZY_BLOCK_LIMIT,
        },
        resSchema: LoadSessionBlocksResponseSchema,
      });
      if (!ctx.store.getState().loadingSessionIds[sessionId]) return;
      const mapped = res.blocks.map(mapStreamBlock);
      for (const blk of mapped) {
        assertInv08StateSafety(blk);
      }
      ctx.store.setState((s) => applyHydratedBlocks(s, sessionId, mapped, Number(res.latestSeq)));
      for (const blk of mapped) {
        if (blk.kind === "a2ui") {
          ctx.a2uiHub.ingestBlock(blk, (sid, sha) => ctx.clef.readBlob(sid, sha));
        }
      }
    });
  } finally {
    ctx.store.setState((s) => ({
      loadingSessionIds: clearLoadingSession(s.loadingSessionIds, sessionId),
    }));
  }
}

export async function loadSessionBlocks(
  ctx: ControllerContext,
  sessionId: string,
  force = false
): Promise<void> {
  const prev = ctx.store.getState();
  if (
    !sessionId ||
    !prev.connected ||
    prev.runtimeMode !== "live" ||
    prev.loadingSessionIds[sessionId]
  )
    return;
  if (!force && prev.loadedSessionIds[sessionId]) return;
  await fetchAndHydrateSessionBlocks(ctx, sessionId);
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
  const nextIds = [...next];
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
