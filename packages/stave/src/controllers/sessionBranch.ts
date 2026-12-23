import { ClefOp, ForkSessionRequestSchema, SessionSchema } from "@solir/protocol";
import { mapSession } from "../clef/mappers";
import type { ControllerContext } from "./types";

interface BranchAnchor {
  readonly eventSeq: number;
  readonly queued?: import("@solir/protocol").QueuedMessageItem;
  readonly id?: string;
  readonly blockId?: string;
  readonly epoch?: number;
}

export async function createBranch(
  ctx: ControllerContext,
  sessionId: string,
  worktreeMode: string,
  anchor: BranchAnchor
) {
  const result = await ctx.clef.call({
    op: ClefOp.SESSION_FORK,
    reqSchema: ForkSessionRequestSchema,
    reqInit: {
      sessionId,
      queueItemId: anchor.queued?.id,
      queuePrompt: anchor.queued?.prompt,
      queueRunId: anchor.queued?.runId,
      upToSeq: BigInt(anchor.eventSeq),
      worktreeMode,
      anchorBlockId: anchor.blockId,
      expectedEpoch: BigInt(anchor.epoch ?? 0),
    },
    resSchema: SessionSchema,
    idempotencyKey: anchor.id ?? crypto.randomUUID(),
    timeoutMs: 60000,
  });
  const forked = mapSession(result);
  if (!forked.id || forked.id === sessionId || (anchor.id && forked.parentSessionId !== sessionId))
    throw new Error("Unexpected branch");
  ctx.store.setState((s) => ({
    sessions: [forked, ...s.sessions.filter((item) => item.id !== forked.id)],
  }));
  return forked;
}
