import type { StreamBlock } from "@solir/protocol";
import {
  assertInv08StateSafety,
  toggleSessionBookmark,
  upsertSessionBlockDescriptor,
} from "../state/store";
import { isClefRpcError } from "../clef/errors";
import { sendWithReceipt, rollbackRejected } from "./sendReceipt";
import { inspectSend, validateReview } from "./sendReview";
import { uploadForSend } from "./composerController";
import { buildSendRequest, clearSentDraft } from "./sendDraft";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import {
  requestSession,
  resolveCreateSessionEnvFields,
  resolveComposerSession,
} from "./connectorSendHelper";
import { stopSession } from "./sessionThreadHelpers";
import { updateSessionView } from "../state/sessionView";
import { parseNonEmptyTrimmed } from "../intents/parsePrimitives";
import { toggleWorkbench } from "./workspaceTabsController";
import { updateSessionStreaming } from "./syncController";
import { runWithErrorToast, type ControllerContext } from "./types";
import { optimisticUserBlockId } from "./userBlockReconcile";

export type ChatHandlers = Pick<
  ParsedIntentRegistry,
  | "composer.cancelSend"
  | "composer.confirmSend"
  | "chat.send"
  | "chat.stop"
  | "sidechat.send"
  | "block.toggleCollapse"
  | "block.toggleBookmark"
>;

function buildUserBlockMeta(
  attachments: readonly string[],
  idempotencyKey: string
): StreamBlock["meta"] {
  if (attachments.length === 0) return { idempotencyKey };
  return { idempotencyKey, attachments: [...attachments] };
}

type State = ReturnType<ControllerContext["store"]["getState"]>;
type Send = ParsedIntentByKind<"chat.send">;
type Confirmation = ParsedIntentByKind<"composer.confirmSend">;

function needsDispatch(initial: State, intent: Send, use: boolean, confirm?: Confirmation) {
  if (initial.processedIdempotencyKeys[intent.idempotencyKey]) return false;
  if (!use) return !confirm;
  if (initial.composerSending) return false;
  if (confirm) return initial.composerReview?.id === confirm.id;
  return !initial.composerReview;
}

async function handleChatSend(ctx: ControllerContext, intent: Send, confirmation?: Confirmation) {
  const initial = ctx.store.getState();
  const { request, useComposer } = buildSendRequest(initial, intent);
  if (!needsDispatch(initial, intent, useComposer, confirmation)) return;
  let draftKey = initial.sessionViewKey;
  if (useComposer)
    updateSessionView(ctx.store, draftKey, () => ({ composerSending: true, composerReview: null }));
  try {
    const pending = useComposer && !confirmation && inspectSend(ctx, initial, intent);
    if (pending) {
      const composerReview = await pending;
      updateSessionView(ctx.store, draftKey, () => ({ composerReview }));
      return;
    }
    if (confirmation && initial.composerReview)
      validateReview(ctx, initial, initial.composerReview, confirmation);
    await submitSend(ctx, { initial, intent, request, useComposer, confirmation }, (key) => {
      draftKey = key;
    });
  } finally {
    if (useComposer) updateSessionView(ctx.store, draftKey, () => ({ composerSending: false }));
  }
}

interface Submission {
  initial: State;
  intent: Send;
  request: ReturnType<typeof buildSendRequest>["request"];
  useComposer: boolean;
  confirmation?: Confirmation;
}

async function submitSend(
  ctx: ControllerContext,
  submission: Submission,
  onBound: (key: string) => void
) {
  const { initial, intent, request, useComposer, confirmation } = submission;
  const key = intent.idempotencyKey;
  const blockId = optimisticUserBlockId(key);
  ctx.store.setState({
    processedIdempotencyKeys: { ...initial.processedIdempotencyKeys, [key]: true },
  });
  let sessionId: string = intent.sessionId;
  let draftKey = initial.sessionViewKey;
  try {
    if (useComposer) {
      ({ sessionId, key: draftKey } = await resolveComposerSession(ctx, draftKey, intent.prompt));
      onBound(draftKey);
    }
    if (!sessionId) throw new Error("Missing session for prompt");
    if (confirmation && initial.composerReview?.handoffRevision)
      request.attachments = [...initial.composerReview.attachments];
    else if (useComposer)
      request.attachments = await uploadForSend(ctx, initial, sessionId, request.attachments);
    const userBlock: StreamBlock = {
      id: blockId,
      sessionId,
      role: "user",
      kind: "text",
      content: request.prompt,
      cli: intent.cli,
      meta: buildUserBlockMeta(request.attachments, key),
      createdAt: new Date().toISOString(),
    };
    assertInv08StateSafety(userBlock);
    ctx.store.setState((s) => ({
      ...updateSessionStreaming(s, sessionId, true),
      blocksById: { ...s.blocksById, [blockId]: userBlock },
      blockIdsBySession: {
        ...s.blockIdsBySession,
        [sessionId]: [...(s.blockIdsBySession[sessionId] ?? []), blockId],
      },
      blockDescriptorsBySession: upsertSessionBlockDescriptor(
        s.blockDescriptorsBySession,
        sessionId,
        userBlock
      ),
    }));
    const res = await sendWithReceipt(ctx, sessionId, key, {
      ...request,
      expectedRevision: initial.sessions.find((s) => s.id === sessionId)?.revision,
      verifyScriptSha256: intent.verifyScriptSha256,
      ...workspaceOptions(initial, useComposer, confirmation),
    });
    if (useComposer) clearSentDraft(ctx.store, initial, draftKey);
    ctx.store.setState((s) => ({
      lastSeqBySession: {
        ...s.lastSeqBySession,
        [sessionId]: Math.max(s.lastSeqBySession[sessionId] ?? 0, Number(res.userEventSeq)),
      },
    }));
  } catch (err) {
    rollbackRejected(ctx, sessionId, key);
    await reviewChangedReceiver(ctx, submission, draftKey, err);
  }
}

async function reviewChangedReceiver(
  ctx: ControllerContext,
  submission: Submission,
  draftKey: string,
  error: unknown
) {
  if (!submission.useComposer || !isClefRpcError(error) || error.reason !== "HANDOFF_REQUIRED")
    throw error;
  const composerReview = await inspectSend(ctx, submission.initial, submission.intent, true);
  updateSessionView(ctx.store, draftKey, () => ({ composerReview }));
}

function workspaceOptions(
  state: ReturnType<ControllerContext["store"]["getState"]>,
  useComposer: boolean,
  confirmation?: ParsedIntentByKind<"composer.confirmSend">
) {
  if (!useComposer) return {};
  const review = state.composerReview;
  let workspaceMode = state.composerMode;
  if (!state.activeProjectId) workspaceMode = "discuss";
  const common = { workspaceMode, agentProfileId: state.composerRoleId };
  if (!confirmation || !review) return common;
  let baselineMode = "";
  if (review.baseline) baselineMode = confirmation.baseline;
  return {
    ...common,
    baselineMode,
    baselineRevision: review.baselineRevision,
    baselineUntracked: [...confirmation.untracked],
    handoffConfirmed: Boolean(review.handoff),
    handoffContext: confirmation.handoff,
    handoffRevision: review.handoffRevision,
  };
}

async function sideChatSession(ctx: ControllerContext) {
  if (ctx.store.getState().workbenchTab !== "sidechat") toggleWorkbench(ctx, "sidechat");
  const state = ctx.store.getState();
  const tab = state.workspaceTabs.find((item) => item.id === state.activeWorkspaceTabId);
  if (!tab || tab.kind !== "sidechat") throw new Error("Side chat is unavailable");
  const existing = state.sessions.find((s) => s.id === tab.targetId && !s.archived);
  if (existing && existing.id !== state.activeSessionId) return existing;
  const created = await requestSession(
    ctx,
    {
      title: ctx.i18n.t("web:tabs.sideChat"),
      toolId: state.selectedCli,
      model: state.selectedModel,
      effort: state.selectedEffort,
      ...resolveCreateSessionEnvFields(state, undefined, undefined, ""),
    },
    JSON.stringify([state.sessionViewKey, tab.id])
  );
  updateSessionView(ctx.store, state.sessionViewKey, (view) => ({
    workspaceTabs: view.workspaceTabs.map((item) => {
      if (item.id !== tab.id || item.kind !== "sidechat") return item;
      return { ...item, targetId: created.id };
    }),
  }));
  return created;
}

async function handleSideChatSend(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"sidechat.send">
) {
  await runWithErrorToast(ctx, "Failed to start side chat", async () => {
    const state = ctx.store.getState();
    const target = await sideChatSession(ctx);
    const sessionId = parseNonEmptyTrimmed(target.id);
    const cli = parseNonEmptyTrimmed(target.cli);
    if (!sessionId || !cli) throw new Error("Invalid side chat session");
    await handleChatSend(ctx, { ...intent, kind: "chat.send", isolated: true, sessionId, cli });
    updateSessionView(ctx.store, state.sessionViewKey, (view) => {
      if (view.sideChatDraft !== state.sideChatDraft || view.sideChatDraft.trim() !== intent.prompt)
        return;
      return { sideChatDraft: "" };
    });
  });
}

export function createChatHandlers(ctx: ControllerContext): ChatHandlers {
  return {
    "composer.cancelSend": ({ id }) => {
      const state = ctx.store.getState();
      if (state.composerReview?.id !== id) return;
      ctx.store.setState({ composerReview: null });
    },
    "composer.confirmSend": (intent) =>
      runWithErrorToast(ctx, "Unable to confirm send", async () => {
        const review = ctx.store.getState().composerReview;
        if (review?.id === intent.id) await handleChatSend(ctx, review.intent, intent);
      }),
    "chat.send": (intent) =>
      runWithErrorToast(ctx, "Failed to dispatch prompt", () => handleChatSend(ctx, intent)),
    "chat.stop": () => stopSession(ctx, ctx.store.getState().activeSessionId),
    "sidechat.send": (intent) => handleSideChatSend(ctx, intent),
    "block.toggleCollapse": (intent) => {
      const prev = ctx.store.getState();
      const target = prev.blocksById[intent.blockId];
      if (!target) return;
      ctx.store.setState({
        blocksById: {
          ...prev.blocksById,
          [intent.blockId]: { ...target, collapsed: !target.collapsed },
        },
      });
    },
    "block.toggleBookmark": (intent) => {
      const prev = ctx.store.getState().bookmarkedBlockIdsBySession;
      const next = toggleSessionBookmark(prev, intent.sessionId, intent.blockId);
      ctx.store.setState({ bookmarkedBlockIdsBySession: next });
    },
  };
}
