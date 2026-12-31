import {
  ClefOp,
  type SessionQueueListResponse,
  SessionQueueListRequestSchema,
  SessionQueueListResponseSchema,
  SessionQueueRecoverRequestSchema,
  SessionQueueRecoverResponseSchema,
  SessionQueueUpsertRequestSchema,
  SessionSteerRequestSchema,
  SessionSteerResponseSchema,
} from "@solir/protocol";
import { mapQueuedMessage, toPbQueueMutationKind } from "../clef/orchestrationMappers";
import { matchesRunningModel, modelAvailable } from "../types/runtimeModels";
import { updateSessionView } from "../state/sessionView";
import { uploadForSend } from "./composerController";
import { attachmentNames, clearSentDraft, formatPromptWithQuote, composerMcps } from "./sendDraft";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";
import type { StaveState } from "../state/types";

const deliveryStatus = { delivered: "delivered", unknown: "unknown" } as const;

async function followUpRequest(
  ctx: ControllerContext,
  fromComposer: boolean | undefined,
  detail: string,
  submit: () => Promise<void>
) {
  const state = ctx.store.getState();
  if (fromComposer && state.composerSending) return;
  const setSending = (composerSending: boolean) =>
    updateSessionView(ctx.store, state.sessionViewKey, () => ({ composerSending }));
  if (fromComposer) setSending(true);
  try {
    await runWithErrorToast(ctx, detail, submit);
  } finally {
    if (fromComposer) setSending(false);
  }
}

function proposalFollowUp(s: StaveState, intent: ParsedIntentByKind<"session.steer">) {
  if (intent.fromComposer && s.composerMode === "propose") return true;
  return s.queuedBySession[intent.sessionId]?.some(
    (q) => q.id === intent.queueItemId && q.workspaceMode === "propose"
  );
}

function queuedModel(s: StaveState, intent: ParsedIntentByKind<"session.queueUpsert">) {
  if (intent.fromComposer && !intent.model && !intent.effort)
    return { model: s.selectedModel, effort: s.selectedEffort };
  return { model: intent.model ?? "", effort: intent.effort ?? "" };
}

export async function handleSessionSteer(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.steer">
): Promise<void> {
  const sent = ctx.store.getState();
  const fromComposer = intent.fromComposer && intent.sessionId === sent.activeSessionId;
  let prompt: string = intent.prompt;
  if (fromComposer) prompt = formatPromptWithQuote(prompt, sent.composerQuote);
  if (intent.fromComposer && !fromComposer) return;
  if (fromComposer && sent.composerMode === "workspace")
    return ctx.showToast(ctx.i18n.t("web:thread.waitTurn"));
  if (proposalFollowUp(sent, intent)) return ctx.showToast(ctx.i18n.t("web:threads.queueProposal"));
  if (fromComposer && !matchesRunningModel(sent)) {
    ctx.showToast(ctx.i18n.t("web:threads.queueModel"));
    return;
  }
  await followUpRequest(ctx, fromComposer, "Failed to steer session", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_STEER,
      reqSchema: SessionSteerRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        prompt,
        expectedRunId: intent.expectedRunId,
        queueItemId: intent.queueItemId,
        followUp: followUpContext(
          sent,
          fromComposer && !intent.queueItemId && intent.expectedRunId
        ),
      },
      resSchema: SessionSteerResponseSchema,
      idempotencyKey: intent.idempotencyKey,
    });
    if (fromComposer && (res.delivered || res.queuedInstead)) clearSentDraft(ctx.store, sent);
    if (res.delivered && !intent.expectedRunId && !intent.queueItemId)
      ctx.showToast("Steer sent to running turn");
    if (res.queuedInstead) {
      ctx.showToast("Queued follow-up message");
    }
  });
}

function queueBlocked(state: StaveState, expectedRunId?: string) {
  return state.composerMode === "workspace" || (state.composerMode === "propose" && !expectedRunId);
}

export async function handleSessionQueueUpsert(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.queueUpsert">
): Promise<void> {
  const sent = ctx.store.getState();
  const fromComposer =
    intent.fromComposer &&
    intent.mutation === "enqueue" &&
    intent.sessionId === sent.activeSessionId;
  if (intent.fromComposer && !fromComposer) return;
  if (fromComposer && queueBlocked(sent, intent.expectedRunId))
    return ctx.showToast(ctx.i18n.t("web:thread.waitTurn"));
  let prompt: string = intent.prompt ?? "";
  let attachments: string[] = [];
  if (fromComposer) {
    prompt = formatPromptWithQuote(prompt, sent.composerQuote);
    attachments = [...sent.composerAttachments];
  }
  const names = attachmentNames(sent, attachments);
  await followUpRequest(ctx, fromComposer, "Failed to update session queue", async () => {
    if (fromComposer) attachments = await uploadForSend(ctx, sent, intent.sessionId, attachments);
    const followUp = followUpContext(sent, fromComposer && intent.expectedRunId);
    const current = ctx.store.getState();
    const pair = queuedModel(sent, intent);
    if (fromComposer && !modelAvailable(current, intent.sessionId, sent.selectedCli, pair))
      throw new Error(ctx.i18n.t("web:composer.modelUnavailable"));
    const before = current.queuedBySession[intent.sessionId];
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_QUEUE_UPSERT,
      reqSchema: SessionQueueUpsertRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        followUp,
        mutation: toPbQueueMutationKind(intent.mutation),
        itemId: intent.itemId ?? "",
        prompt,
        ...pair,
        attachments,
        attachmentNames: names,
        orderedIds: [...(intent.orderedIds ?? [])],
      },
      resSchema: SessionQueueListResponseSchema,
    });
    if (fromComposer) clearSentDraft(ctx.store, sent);
    acceptQueue(ctx, intent.sessionId, before, res);
  });
}

export async function handleSessionQueueList(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.queueList">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load session queue", async () => {
    const before = ctx.store.getState().queuedBySession[intent.sessionId];
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_QUEUE_LIST,
      reqSchema: SessionQueueListRequestSchema,
      reqInit: { sessionId: intent.sessionId },
      resSchema: SessionQueueListResponseSchema,
    });
    acceptQueue(ctx, intent.sessionId, before, res);
  });
}

function followUpContext(sent: StaveState, runId: string | undefined | false) {
  if (!runId) return undefined;
  let workspaceMode = sent.composerMode;
  if (!sent.activeProjectId) workspaceMode = "discuss";
  return {
    runId,
    workspaceMode,
    toolId: sent.selectedCli,
    agentProfileId: sent.composerRoleId,
    mountedMcps: composerMcps(sent),
    mountedSkills: [...sent.composerMountedSkills],
    collaborationMode: sent.collaborationMode,
  };
}

function acceptQueue(
  ctx: ControllerContext,
  requestedId: string,
  before: StaveState["queuedBySession"][string] | undefined,
  res: SessionQueueListResponse
) {
  const sessionId = res.sessionId || requestedId;
  if (sessionId !== requestedId || before !== ctx.store.getState().queuedBySession[sessionId])
    return;
  ctx.store.setState((s) => ({
    queuedBySession: {
      ...s.queuedBySession,
      [sessionId]: res.items.map(mapQueuedMessage),
    },
  }));
}

export async function recoverQueue(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.queueRecover">
) {
  const { sessionId, itemId, action, prompt, runId } = intent;
  const state = ctx.store.getState();
  const before = state.queuedBySession[sessionId];
  const item = before?.find((q) => q.id === itemId);
  const session = state.sessions.find((x) => x.id === sessionId);
  if (!item || !session || item.prompt !== prompt || item.runId !== runId) return;
  await runWithErrorToast(ctx, ctx.i18n.t("web:queue.failed"), async () => {
    const result = await ctx.clef.call({
      op: ClefOp.SESSION_QUEUE_RECOVER,
      reqSchema: SessionQueueRecoverRequestSchema,
      resSchema: SessionQueueRecoverResponseSchema,
      reqInit: {
        action,
        sessionId,
        itemId,
        prompt,
        expectedRunId: runId,
        expectedEpoch: BigInt(session.epoch),
      },
    });
    if (result.items.some((x) => x.sessionId !== sessionId))
      throw new Error("Invalid queue receipt");
    if (ctx.store.getState().queuedBySession[sessionId] === before) {
      ctx.store.setState((s) => ({
        queuedBySession: { ...s.queuedBySession, [sessionId]: result.items.map(mapQueuedMessage) },
      }));
    }
    if (ctx.store.getState().activeSessionId !== sessionId) return;
    if (result.status === deliveryStatus.delivered)
      ctx.showToast(ctx.i18n.t("web:queue.delivered"));
    if (result.status === deliveryStatus.unknown) ctx.showToast(ctx.i18n.t("web:queue.unknown"));
  });
}
