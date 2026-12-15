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
import { collectReconciledOptimisticIds, mergeReconciledUserBlock } from "./userBlockReconcile";

const DEFAULT_LAZY_BLOCK_LIMIT = 100;

function mergeSessionBlockIds(
  existing: readonly string[],
  incoming: readonly StreamBlock[]
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const block of incoming) {
    if (seen.has(block.id)) continue;
    seen.add(block.id);
    out.push(block.id);
  }
  for (const id of existing) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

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

export async function loadSessionBlocksIfNeeded(
  ctx: ControllerContext,
  sessionId: string
): Promise<void> {
  const prev = ctx.store.getState();
  if (!prev.connected || prev.runtimeMode !== "live") return;
  if (prev.loadedSessionIds[sessionId] || prev.loadingSessionIds[sessionId]) return;
  if (!prev.sessions.some((s) => s.id === sessionId)) return;
  await fetchAndHydrateSessionBlocks(ctx, sessionId);
}

export async function loadSessionBlocks(
  ctx: ControllerContext,
  sessionId: string,
  force: boolean
): Promise<void> {
  const prev = ctx.store.getState();
  if (prev.loadingSessionIds[sessionId]) return;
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
  const reconciled = collectReconciledOptimisticIds(existingIds, state.blocksById, blocks);
  const mergedByIncomingId = new Map<string, StreamBlock>();
  const nextBlocksById: Record<string, StreamBlock> = { ...state.blocksById };
  for (const [optId, incomingBlk] of reconciled) {
    mergedByIncomingId.set(
      incomingBlk.id,
      mergeReconciledUserBlock(state.blocksById[optId], incomingBlk)
    );
    delete nextBlocksById[optId];
  }
  for (const blk of blocks) {
    nextBlocksById[blk.id] = mergedByIncomingId.get(blk.id) ?? blk;
  }
  const survivingExisting = existingIds.filter((id) => !reconciled.has(id));
  const nextIds = mergeSessionBlockIds(survivingExisting, blocks);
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
