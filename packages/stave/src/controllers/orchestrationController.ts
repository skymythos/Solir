import {
  recoverQueue,
  handleSessionQueueList,
  handleSessionQueueUpsert,
  handleSessionSteer,
} from "./followUpController";
import {
  ClefOp,
  SessionSchema,
  SessionSearchRequestSchema,
  SessionSearchResponseSchema,
  SessionTakeoverLocalRequestSchema,
  SetSessionPinnedRequestSchema,
  type SessionSearchHitSummary,
  type SessionSummary,
} from "@solir/protocol";
import { mapSession, mapSessionSearchHit } from "../clef/mappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import type { ChatHandlers } from "./chatController";
import { createOrchestrationDagHandlers } from "./orchestrationDagHelpers";
import { createOrchestrationGovernanceHandlers } from "./orchestrationGovernanceHelpers";
import { createOrchestrationReviewHandlers } from "./orchestrationReviewHelpers";
import { createBranch } from "./sessionBranch";
import { replaceHistoryAction } from "./historyActions";
import { selectSession } from "./sessionThreadHelpers";
import { showErrorToast, runWithErrorToast, type ControllerContext } from "./types";

type OrchestrationHandlers = Pick<
  ParsedIntentRegistry,
  | "session.steer"
  | "session.queueUpsert"
  | "session.queueRecover"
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
  | "governance.setAgentPermission"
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

function canFork(
  action: import("../state/historyAction").HistoryAction,
  active: string,
  seq: number
) {
  return (
    !action.pending &&
    action.mode === "fork" &&
    active === action.sessionId &&
    seq === action.eventSeq
  );
}

function branchMode(mode: string, confirmed: boolean) {
  if (mode === "same_worktree" && confirmed) return "linked";
  return mode;
}
async function handleSessionForkAtTurn(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.forkAtTurn">
): Promise<void> {
  const source = ctx.store.getState();
  const action = source.historyActions[intent.sessionId];
  if (action && !canFork(action, source.activeSessionId, intent.upToSeq)) return;
  if (action) replaceHistoryAction(ctx, action, { pending: true, error: undefined });
  try {
    const mode = branchMode(intent.worktreeMode, Boolean(action));
    const child = await createBranch(
      ctx,
      intent.sessionId,
      mode,
      action ?? { eventSeq: intent.upToSeq }
    );
    if (action) replaceHistoryAction(ctx, action);
    if (ctx.store.getState().sessionViewKey !== source.sessionViewKey) return;
    await selectSession(ctx, { kind: "session.select", sessionId: child.id });
  } catch (err) {
    if (action) replaceHistoryAction(ctx, action, { pending: false, error: "failed" });
    showErrorToast(ctx, err, ctx.i18n.t("web:history.forkFailed"));
  }
}

async function handleSessionSearch(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.search">
): Promise<void> {
  if (!intent.query) {
    ctx.store.setState({ sessionSearchQuery: "", sessionSearchHits: [], sessionSearchBusy: false });
    return;
  }
  const pending: readonly SessionSearchHitSummary[] = [];
  ctx.store.setState({
    sessionSearchQuery: intent.query,
    sessionSearchBusy: true,
    sessionSearchHits: pending,
  });
  const current = () => ctx.store.getState().sessionSearchHits === pending;
  try {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_SEARCH,
      reqSchema: SessionSearchRequestSchema,
      reqInit: { query: intent.query, limit: intent.limit },
      resSchema: SessionSearchResponseSchema,
    });
    if (current())
      ctx.store.setState({
        sessionSearchHits: res.hits.map(mapSessionSearchHit),
        sessionSearchBusy: false,
      });
  } catch (err) {
    if (!current()) return;
    ctx.store.setState({ sessionSearchBusy: false });
    showErrorToast(ctx, err, ctx.i18n.t("web:chatFind.failed"));
  }
}

export function createOrchestrationHandlers(
  ctx: ControllerContext,
  chatHandlers: ChatHandlers
): OrchestrationHandlers {
  return {
    "session.steer": (intent) => handleSessionSteer(ctx, intent),
    "session.queueUpsert": (intent) => handleSessionQueueUpsert(ctx, intent),
    "session.queueRecover": (intent) => recoverQueue(ctx, intent),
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
