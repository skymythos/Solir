import {
  ClefOp,
  SendPromptRequestSchema,
  SessionReceiptRequestSchema,
  type TurnEvent,
  SendPromptResponseSchema,
} from "@solir/protocol";
import { ClefRpcError } from "../clef/errors";
import { projectRun, runControls, updateSessionStreaming } from "./syncTurnReducers";
import { runOpen } from "../clef/runProjection";
import type { ControllerContext } from "./types";
import { rollbackSend, type buildSendRequest } from "./sendDraft";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { evictSessionBlocksPatch } from "../state/sessionHydration";
import type { HistoryAction } from "../state/historyAction";

export async function confirmHistoryReceipt(ctx: ControllerContext, item: HistoryAction) {
  const sid = item.sessionId;
  ctx.store.setState((state) => {
    if (state.historyActions[sid]?.id !== item.id) return state;
    const historyActions = { ...state.historyActions };
    delete historyActions[sid];
    const current = state.sessions.find((s) => s.id === sid);
    if (!current || current.epoch > item.epoch) return { historyActions };
    return { historyActions, ...evictSessionBlocksPatch(state, sid, item.eventSeq - 1) };
  });
  await loadSessionBlocks(ctx, sid, true);
}

function lookupReceipt(ctx: ControllerContext, sessionId: string, requestKey: string) {
  return ctx.clef.call({
    op: ClefOp.SESSION_RECEIPT,
    reqSchema: SessionReceiptRequestSchema,
    reqInit: { sessionId, requestKey },
    resSchema: SendPromptResponseSchema,
  });
}

export async function recheckReceipt(ctx: ControllerContext, sessionId: string, key: string) {
  try {
    const response = await lookupReceipt(ctx, sessionId, key);
    resolveReceipt(ctx, sessionId, key, response.run);
    const action = ctx.store.getState().historyActions[sessionId];
    if (action?.id === key) await confirmHistoryReceipt(ctx, action);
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
    replaceBlockId?: string;
    replaceEventSeq?: bigint;
    keepResponses?: boolean;
    workspaceMode?: string;
    agentProfileId?: string;
    verifyScriptSha256?: string;
    coordinationRevision?: string;
    threadStarts?: { proposalId: string; model: string; effort: string; note: string }[];
  }
) {
  const res = await ctx.clef
    .call({
      op: (request.replaceEventSeq && ClefOp.SESSION_REVISE) || ClefOp.SESSION_SEND,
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
          ...updateSessionStreaming(s, sessionId, true),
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
