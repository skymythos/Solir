import {
  ClefOp,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
} from "@solir/protocol";
import { mapStreamBlock } from "../clef/mappers";
import { blockResources, type ResourcePage } from "../state/conversationResources";
import { assertInv08StateSafety } from "../state/causalEnvelope";
import type { ControllerContext } from "./types";

const resourceBatchSize = 200;

function setPage(ctx: ControllerContext, sid: string, next: ResourcePage) {
  ctx.store.setState((s) => ({ resourcesBySession: { ...s.resourcesBySession, [sid]: next } }));
}

function nextResourcePage(ctx: ControllerContext, sid: string): ResourcePage | undefined {
  const s = ctx.store.getState();
  const history = s.historyBySession[sid];
  if (!sid || !history?.cursor || !s.connected) return;
  const prev = s.resourcesBySession[sid];
  if (prev?.epoch !== history.epoch)
    return { rows: [], cursor: history.cursor, epoch: history.epoch, status: "loading" };
  if (!prev.cursor || prev.status === "loading") return;
  return { ...prev, status: "loading" };
}

function nextCursor(
  sid: string,
  page: ResourcePage,
  result: import("@solir/protocol").LoadSessionBlocksResponse
) {
  const cursor = Number(result.nextBeforeSeq);
  if (result.sessionId !== sid || Number(result.epoch) !== page.epoch)
    throw new Error("Stale resource page");
  if (!result.hasMore) return 0;
  if (!cursor || cursor >= page.cursor) throw new Error("Invalid resource cursor");
  return cursor;
}

export async function earlierResources(ctx: ControllerContext) {
  const sid = ctx.store.getState().activeSessionId;
  const request = nextResourcePage(ctx, sid);
  if (!request) return;
  setPage(ctx, sid, request);
  try {
    const result = await ctx.clef.call({
      op: ClefOp.SESSION_LOAD_BLOCKS,
      reqSchema: LoadSessionBlocksRequestSchema,
      resSchema: LoadSessionBlocksResponseSchema,
      reqInit: {
        sessionId: sid,
        resourcesOnly: true,
        limit: resourceBatchSize,
        beforeSeq: BigInt(request.cursor),
        expectedEpoch: BigInt(request.epoch),
      },
    });
    const cursor = nextCursor(sid, request, result);
    const rows = result.blocks.toReversed().flatMap((raw) => {
      const block = mapStreamBlock(raw);
      if (block.sessionId !== sid) throw new Error("Unexpected resource");
      assertInv08StateSafety(block);
      return blockResources(block);
    });
    if (ctx.store.getState().resourcesBySession[sid] !== request) return;
    setPage(ctx, sid, {
      ...request,
      status: "ready",
      rows: [...request.rows, ...rows],
      cursor,
    });
  } catch {
    if (ctx.store.getState().resourcesBySession[sid] !== request) return;
    setPage(ctx, sid, { ...request, status: "failed" });
  }
}
