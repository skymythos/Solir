import {
  ClefOp,
  ForkSessionRequestSchema,
  SessionQueueListRequestSchema,
  SessionQueueListResponseSchema,
  SessionQueueUpsertRequestSchema,
  SessionSchema,
  SessionSearchRequestSchema,
  SessionSearchResponseSchema,
  SessionSteerRequestSchema,
  SessionSteerResponseSchema,
  SessionTakeoverLocalRequestSchema,
  SetSessionPinnedRequestSchema,
  type SessionSummary,
} from "@solir/protocol";
import { mapSession, mapSessionSearchHit } from "../clef/mappers";
import { mapQueuedMessage, toPbQueueMutationKind } from "../clef/orchestrationMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { clearSentDraft, formatPromptWithQuote } from "./sendDraft";
import type { ChatHandlers } from "./chatController";
import { createOrchestrationDagHandlers } from "./orchestrationDagHelpers";
import { createOrchestrationGovernanceHandlers } from "./orchestrationGovernanceHelpers";
import { createOrchestrationReviewHandlers } from "./orchestrationReviewHelpers";
import { refreshProjectWorkspace } from "./projectHelpers";
import { runWithErrorToast, type ControllerContext } from "./types";

export type OrchestrationHandlers = Pick<
  ParsedIntentRegistry,
  | "session.steer"
  | "session.queueUpsert"
  | "session.queueList"
  | "session.setPinned"
  | "session.takeoverLocal"
  | "session.forkAtTurn"
  | "session.search"
  | "orchestration.dagRefresh"
  | "orchestration.dagDispatch"
  | "orchestration.gateCreate"
  | "orchestration.gateResolve"
  | "governance.refreshTrustLedger"
  | "governance.setTrustEntry"
  | "governance.refreshAudit"
  | "governance.setGuardianPolicy"
  | "governance.overrideReceipt"
  | "review.addDiffNote"
  | "review.removeDiffNote"
  | "review.clearDiffNotes"
  | "review.deliverNotes"
  | "worktree.dismissRecoveryNotice"
  | "attention.ackSession"
>;

function updateSession(ctx: ControllerContext, updated: SessionSummary) {
  ctx.store.setState(({ sessions }) => {
    const index = sessions.findIndex((s) => s.id === updated.id);
    if (index < 0) return { sessions: [updated, ...sessions] };
    return { sessions: sessions.with(index, updated) };
  });
}

async function handleSessionSteer(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.steer">
): Promise<void> {
  const sent = ctx.store.getState();
  const fromComposer = intent.fromComposer && intent.sessionId === sent.activeSessionId;
  let prompt: string = intent.prompt;
  if (fromComposer) prompt = formatPromptWithQuote(prompt, sent.composerQuote);
  await runWithErrorToast(ctx, "Failed to steer session", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_STEER,
      reqSchema: SessionSteerRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        prompt,
      },
      resSchema: SessionSteerResponseSchema,
      idempotencyKey: intent.idempotencyKey,
    });
    if (fromComposer && (res.delivered || res.queuedInstead)) clearSentDraft(ctx.store, sent);
    if (res.delivered) {
      ctx.showToast("Steer sent to running turn");
      return;
    }
    if (res.queuedInstead) {
      ctx.showToast("Queued follow-up message");
    }
  });
}

async function handleSessionQueueUpsert(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.queueUpsert">
): Promise<void> {
  const sent = ctx.store.getState();
  const fromComposer =
    intent.fromComposer &&
    intent.mutation === "enqueue" &&
    intent.sessionId === sent.activeSessionId;
  let prompt: string = intent.prompt ?? "";
  let attachments: string[] = [];
  if (fromComposer) {
    prompt = formatPromptWithQuote(prompt, sent.composerQuote);
    attachments = [...sent.composerAttachments];
  }
  await runWithErrorToast(ctx, "Failed to update session queue", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_QUEUE_UPSERT,
      reqSchema: SessionQueueUpsertRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        mutation: toPbQueueMutationKind(intent.mutation),
        itemId: intent.itemId ?? "",
        prompt,
        model: intent.model ?? "",
        effort: intent.effort ?? "",
        attachments,
        orderedIds: [...(intent.orderedIds ?? [])],
      },
      resSchema: SessionQueueListResponseSchema,
    });
    if (fromComposer) clearSentDraft(ctx.store, sent);
    const sessionId = res.sessionId || intent.sessionId;
    ctx.store.setState((s) => ({
      queuedBySession: {
        ...s.queuedBySession,
        [sessionId]: res.items.map(mapQueuedMessage),
      },
    }));
  });
}

async function handleSessionQueueList(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.queueList">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load session queue", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_QUEUE_LIST,
      reqSchema: SessionQueueListRequestSchema,
      reqInit: { sessionId: intent.sessionId },
      resSchema: SessionQueueListResponseSchema,
    });
    const sessionId = res.sessionId || intent.sessionId;
    ctx.store.setState((s) => ({
      queuedBySession: {
        ...s.queuedBySession,
        [sessionId]: res.items.map(mapQueuedMessage),
      },
    }));
  });
}

async function handleSessionSetPinned(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.setPinned">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to update pinned state", async () => {
    const updated = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_SET_PINNED,
        reqSchema: SetSessionPinnedRequestSchema,
        reqInit: { sessionId: intent.sessionId, pinned: intent.pinned },
        resSchema: SessionSchema,
      })
    );
    updateSession(ctx, updated);
    if (updated.pinned) {
      ctx.showToast("Session pinned");
      return;
    }
    ctx.showToast("Session unpinned");
  });
}

async function handleSessionTakeoverLocal(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.takeoverLocal">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to take over session locally", async () => {
    const updated = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_TAKEOVER_LOCAL,
        reqSchema: SessionTakeoverLocalRequestSchema,
        reqInit: { sessionId: intent.sessionId },
        resSchema: SessionSchema,
      })
    );
    updateSession(ctx, updated);
    ctx.showToast("Session handed back to local client");
  });
}

async function handleSessionForkAtTurn(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.forkAtTurn">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to fork session at turn", async () => {
    const forked = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_FORK,
        reqSchema: ForkSessionRequestSchema,
        reqInit: {
          sessionId: intent.sessionId,
          upToSeq: BigInt(intent.upToSeq),
          worktreeMode: intent.worktreeMode,
        },
        resSchema: SessionSchema,
      })
    );
    ctx.store.setState((s) => ({
      sessions: [forked, ...s.sessions.filter((item) => item.id !== forked.id)],
      activeSessionId: forked.id,
      activeProjectId: forked.projectId ?? null,
      isStreaming: Boolean(s.streamingBySession[forked.id]),
    }));
    ctx.showToast(`Forked session "${forked.title}"`);
    if (forked.projectId) {
      await refreshProjectWorkspace(ctx, forked.projectId, forked.id);
    }
  });
}

async function handleSessionSearch(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.search">
): Promise<void> {
  if (!intent.query) {
    ctx.store.setState({ sessionSearchQuery: "", sessionSearchHits: [], sessionSearchBusy: false });
    return;
  }
  ctx.store.setState({ sessionSearchQuery: intent.query, sessionSearchBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to search sessions", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.SESSION_SEARCH,
        reqSchema: SessionSearchRequestSchema,
        reqInit: { query: intent.query, limit: intent.limit },
        resSchema: SessionSearchResponseSchema,
      });
      if (ctx.store.getState().sessionSearchQuery !== intent.query) return;
      ctx.store.setState({ sessionSearchHits: res.hits.map(mapSessionSearchHit) });
    });
  } finally {
    if (ctx.store.getState().sessionSearchQuery === intent.query) {
      ctx.store.setState({ sessionSearchBusy: false });
    }
  }
}

export function createOrchestrationHandlers(
  ctx: ControllerContext,
  chatHandlers: ChatHandlers
): OrchestrationHandlers {
  return {
    "session.steer": (intent) => handleSessionSteer(ctx, intent),
    "session.queueUpsert": (intent) => handleSessionQueueUpsert(ctx, intent),
    "session.queueList": (intent) => handleSessionQueueList(ctx, intent),
    "session.setPinned": (intent) => handleSessionSetPinned(ctx, intent),
    "session.takeoverLocal": (intent) => handleSessionTakeoverLocal(ctx, intent),
    "session.forkAtTurn": (intent) => handleSessionForkAtTurn(ctx, intent),
    "session.search": (intent) => handleSessionSearch(ctx, intent),
    ...createOrchestrationDagHandlers(ctx),
    ...createOrchestrationGovernanceHandlers(ctx),
    ...createOrchestrationReviewHandlers(ctx, chatHandlers),
  };
}
