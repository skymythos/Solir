import {
  ClefOp,
  SendPromptRequestSchema,
  SessionReceiptRequestSchema,
  type TurnEvent,
  SendPromptResponseSchema,
} from "@solir/protocol";
import { ClefRpcError } from "../clef/errors";
import { projectRun, runControls, runOpen, updateSessionStreaming } from "./syncTurnReducers";
import type { ControllerContext } from "./types";
import { rollbackSend, type buildSendRequest } from "./sendDraft";

function lookupReceipt(ctx: ControllerContext, sessionId: string, requestKey: string) {
  return ctx.clef.call({
    op: ClefOp.SESSION_RECEIPT,
    reqSchema: SessionReceiptRequestSchema,
    reqInit: { sessionId, requestKey },
    resSchema: SendPromptResponseSchema,
    timeoutMs: 10000,
  });
}

export async function recheckReceipt(ctx: ControllerContext, sessionId: string, key: string) {
  try {
    const response = await lookupReceipt(ctx, sessionId, key);
    resolveReceipt(ctx, sessionId, key, response.run);
  } catch (error) {
    if (
      error instanceof ClefRpcError &&
      error.reason === "PROMPT_NOT_RECORDED" &&
      ctx.store.getState().pendingReceipts[sessionId] === key
    ) {
      rollbackSend(ctx.store, sessionId, key);
      resolveReceipt(ctx, sessionId, key);
    }
    throw error;
  }
}

export async function sendWithReceipt(
  ctx: ControllerContext,
  sessionId: string,
  key: string,
  request: ReturnType<typeof buildSendRequest>["request"] & {
    expectedRevision?: string;
    verifyScriptSha256?: string;
  }
) {
  const res = await ctx.clef
    .call({
      op: ClefOp.SESSION_SEND,
      timeoutMs: 30000,
      reqSchema: SendPromptRequestSchema,
      reqInit: { ...request, sessionId },
      resSchema: SendPromptResponseSchema,
      idempotencyKey: key,
    })
    .catch(async (error: unknown) => {
      if (error instanceof ClefRpcError) throw error;
      return lookupReceipt(ctx, sessionId, key).catch((failure: unknown) => {
        if (failure instanceof ClefRpcError && failure.reason === "PROMPT_NOT_RECORDED")
          throw failure;
        ctx.store.setState((s) => ({
          pendingReceipts: { ...s.pendingReceipts, [sessionId]: key },
          stopBySession: { ...s.stopBySession, [sessionId]: "recheck" as const },
        }));
        throw error;
      });
    });
  const run = res.run;
  if (run) ctx.store.setState((s) => projectRun(s, run));
  return res;
}

function resolveReceipt(ctx: ControllerContext, sessionId: string, key: string, run?: TurnEvent) {
  if (ctx.store.getState().pendingReceipts[sessionId] !== key) return;
  ctx.store.setState((state) => {
    const pendingReceipts = { ...state.pendingReceipts };
    const stopBySession = { ...state.stopBySession };
    delete pendingReceipts[sessionId];
    delete stopBySession[sessionId];
    const next = { ...state, pendingReceipts, stopBySession };
    const projected = run && projectRun(next, run);
    const sessions = projected?.sessions ?? state.sessions;
    const status = sessions.find((item) => item.id === sessionId)?.latestRun?.status;
    return { sessions, pendingReceipts, ...runControls(next, sessionId, status ?? "") };
  });
}

export function rollbackRejected(ctx: ControllerContext, sessionId: string, key: string) {
  if (ctx.store.getState().pendingReceipts[sessionId] === key) return;
  rollbackSend(ctx.store, sessionId, key);
  if (!sessionId) return;
  ctx.store.setState((s) => {
    const run = s.sessions.find((x) => x.id === sessionId)?.latestRun;
    if (run && runOpen(run.status)) return {};
    return updateSessionStreaming(s, sessionId, false);
  });
}
