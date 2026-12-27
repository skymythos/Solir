import {
  ClefOp,
  SelectResponseRequestSchema,
  SelectResponseResultSchema,
  type StreamBlock,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import type { StaveState } from "../state/types";
import { mapSession } from "../clef/mappers";
import { conversationFind } from "./conversationFind";
import { projectSessionHead } from "./syncTurnReducers";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { showErrorToast, type ControllerContext } from "./types";

type PickResponse = ParsedIntentByKind<"history.select">;

import { responseState } from "../state/conversationSelectors";
function position(block: StreamBlock, step: number) {
  const { responseCount = 0, responseIndex = 0 } = block.meta ?? {};
  const next = responseIndex + step;
  if (next >= 0 && next < responseCount) return next;
  return undefined;
}
function validPrompt(
  block: StreamBlock | undefined,
  id: string
): block is StreamBlock & { readonly meta: { readonly eventSeq: number } } {
  return block?.role === "user" && block.sessionId === id && !!block.meta?.eventSeq;
}
function target(state: StaveState, action: PickResponse) {
  const id = state.activeSessionId;
  const session = state.sessions.find((s) => s.id === id);
  if (
    !session?.revision ||
    action.viewKey !== state.sessionViewKey ||
    responseState(state, id) !== "ready"
  )
    return;
  const block = state.blocksById[action.blockId];
  if (!validPrompt(block, id)) return;
  const next = position(block, action.step);
  if (next === undefined) return;
  return {
    sessionId: id,
    promptId: block.id,
    eventSeq: BigInt(block.meta.eventSeq),
    expectedRevision: session.revision,
    responseIndex: next,
  };
}

export async function chooseResponse(ctx: ControllerContext, action: PickResponse) {
  const before = ctx.store.getState();
  const choice = target(before, action);
  if (!choice) return;
  const { sessionId: sid } = choice;
  ctx.store.setState({ responsePicking: { ...before.responsePicking, [sid]: true } });
  try {
    const result = await ctx.clef.call({
      op: ClefOp.SESSION_SELECT_RESPONSE,
      reqSchema: SelectResponseRequestSchema,
      resSchema: SelectResponseResultSchema,
      reqInit: choice,
    });
    if (!result.session || result.session.id !== sid || !result.promptId)
      throw new Error("Missing response");
    const session = mapSession(result.session);
    ctx.store.setState((state) => {
      const old = state.sessions.find((s) => s.id === sid);
      if (!old || old.epoch >= session.epoch) return state;
      return projectSessionHead(state, old, session);
    });
    const now = ctx.store.getState();
    if (
      now.sessionViewKey !== action.viewKey ||
      now.sessions.find((s) => s.id === sid)?.epoch !== session.epoch
    )
      return;
    conversationFind(ctx, {
      kind: "conversation.find",
      action: "jump",
      sessionId: sid,
      blockId: result.promptId,
      epoch: session.epoch,
      eventSeq: Number(choice.eventSeq),
    });
    await loadSessionBlocks(ctx, sid, true);
  } catch (error) {
    showErrorToast(ctx, error, ctx.i18n.t("web:responses.failed"));
    await loadSessionBlocks(ctx, sid, true);
  } finally {
    ctx.store.setState((s) => {
      const responsePicking = { ...s.responsePicking };
      delete responsePicking[sid];
      return { responsePicking };
    });
  }
}
