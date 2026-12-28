import { assertTargetModel, revisionRequest } from "./sendDraft";
import type { SessionSummary, StreamBlock } from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import {
  editablePrompt,
  hasUnsavedEdit,
  historySource,
  matchesPrompt,
  previousPromptId,
  submissionTarget,
  type HistoryAction,
} from "../state/historySelectors";
import { modelAvailable, revisionSelection } from "../types/runtimeModels";
import type { StaveState } from "../state/types";
import { isClefRpcError } from "../clef/errors";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { confirmHistoryReceipt, recheckReceipt, sendWithReceipt } from "./sendReceipt";
import { showErrorToast, type ControllerContext } from "./types";

type Action = ParsedIntentByKind<"history.action">;
type Mode = HistoryAction["mode"];

export function replaceHistoryAction(
  ctx: ControllerContext,
  item: HistoryAction,
  patch?: Partial<HistoryAction>
) {
  ctx.store.setState((state) => {
    const sid = item.sessionId;
    if (state.historyActions[sid]?.id !== item.id) return state;
    const historyActions = { ...state.historyActions };
    if (patch) historyActions[sid] = { ...state.historyActions[sid], ...patch };
    else delete historyActions[sid];
    return { historyActions };
  });
}

export function historyAction(ctx: ControllerContext, intent: Action) {
  const state = ctx.store.getState();
  const item = state.historyActions[state.activeSessionId];
  if (item?.pending) return;
  const { action } = intent;
  if (action === "edit" || action === "retry" || action === "fork") {
    if (hasUnsavedEdit(state, item)) return ctx.showToast(ctx.i18n.t("web:history.finishEdit"));
    return openHistoryAction(ctx, state, action, intent.blockId);
  }
  if (!item || item.id !== intent.id) return;
  return continueAction(ctx, state, item, intent);
}

async function acceptNewer(ctx: ControllerContext, state: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  if (
    item.error === "changed" &&
    state.sessions.find((s) => s.id === sid)?.revision === item.revision
  )
    await loadSessionBlocks(ctx, sid, true);
  const current = ctx.store.getState();
  const target = historySource(current, sid);
  if (
    target &&
    target.cli === item.toolId &&
    target.revision !== item.revision &&
    matchesPrompt(current, item)
  )
    replaceHistoryAction(ctx, item, {
      revision: target.revision ?? "",
      epoch: target.epoch,
      reviewedNewer: true,
      error: undefined,
    });
}

function continueAction(
  ctx: ControllerContext,
  state: StaveState,
  item: HistoryAction,
  intent: Action
) {
  switch (intent.action) {
    case "acceptNewer":
      return acceptNewer(ctx, state, item);
    case "cancel":
      return replaceHistoryAction(ctx, item);
    case "change":
      if (item.mode !== "edit") return;
      return replaceHistoryAction(ctx, item, { text: intent.text ?? "" });
    case "model":
      return changeRetryModel(ctx, state, item, { model: intent.model, effort: intent.effort });
    case "followUp":
      return copyToFollowUp(ctx, item);
    case "reload":
      return checkReceipt(ctx, state, item);
    case "send":
      return revise(ctx, state, item);
  }
}

function changeRetryModel(
  ctx: ControllerContext,
  state: StaveState,
  item: HistoryAction,
  retrySelection: NonNullable<HistoryAction["retrySelection"]>
) {
  if (item.mode !== "retry" || item.toolId !== state.selectedCli) return;
  const target = submissionTarget(state, item);
  if (!target || target.cli !== item.toolId || target.revision !== item.revision) return;
  if (!modelAvailable(state, item.sessionId, item.toolId, retrySelection))
    return ctx.showToast(ctx.i18n.t("web:composer.modelUnavailable"));
  replaceHistoryAction(ctx, item, { retrySelection });
}

async function checkReceipt(ctx: ControllerContext, state: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  if (state.pendingReceipts[sid] !== item.id) return;
  replaceHistoryAction(ctx, item, { pending: true });
  try {
    await recheckReceipt(ctx, sid, item.id);
  } catch (err) {
    let error: HistoryAction["error"] = "uncertain";
    if (ctx.store.getState().pendingReceipts[sid] !== item.id) error = "failed";
    replaceHistoryAction(ctx, item, { pending: false, error });
    showErrorToast(ctx, err, ctx.i18n.t("web:history.uncertain"));
  }
}

function openHistoryAction(
  ctx: ControllerContext,
  state: StaveState,
  mode: Mode,
  blockId?: string
) {
  const sid = state.activeSessionId;
  const session = historySource(state, sid);
  if (!session) return;
  const target = state.blocksById[blockId ?? ""];
  if (blockId && target?.sessionId !== sid) return;
  if (mode !== "fork" && !editablePrompt(target)) {
    if (mode === "retry") return findPrompt(ctx, state, target);
    return;
  }
  return recordAction(ctx, session, mode, target);
}

function recordAction(
  ctx: ControllerContext,
  session: SessionSummary,
  mode: Mode,
  target?: StreamBlock
) {
  const state = ctx.store.getState();
  const sid = session.id;
  let retrySelection;
  if (mode === "retry") retrySelection = revisionSelection(state, session);
  const item: HistoryAction = {
    mode,
    toolId: session.cli,
    retrySelection,
    sessionId: sid,
    id: crypto.randomUUID(),
    blockId: target?.id ?? "",
    eventSeq: target?.meta?.eventSeq ?? session.lastSeq,
    epoch: session.epoch,
    revision: session.revision ?? "",
    text: target?.content ?? "",
  };
  ctx.store.setState({ historyActions: { ...state.historyActions, [sid]: item } });
}

function stateAction(state: StaveState, sid: string) {
  return state.historyActions[sid]?.id;
}
function nextPromptPage(s: StaveState, sid: string) {
  if (s.loadingSessionIds[sid]) return;
  return s.historyBySession[sid]?.cursor;
}
function promptEpoch(s: StaveState, sid: string) {
  return s.sessions.find((row) => row.id === sid)?.epoch;
}
async function findPrompt(ctx: ControllerContext, initial: StaveState, answer?: StreamBlock) {
  const sid = initial.activeSessionId;
  const previous = stateAction(initial, sid);
  const expected = promptEpoch(initial, sid);
  let state = initial;
  while (state.activeSessionId === sid && stateAction(state, sid) === previous) {
    if (promptEpoch(state, sid) !== expected) return;
    const prompt = previousPromptId(state, sid, answer);
    if (prompt) {
      openHistoryAction(ctx, state, "retry", prompt);
      return;
    }
    const cursor = nextPromptPage(state, sid);
    if (!cursor) break;
    await loadSessionBlocks(ctx, sid, false, true);
    state = ctx.store.getState();
    if (state.historyBySession[sid]?.cursor === cursor) break;
  }
  ctx.showToast(ctx.i18n.t("web:history.noPrompt"));
}

function copyToFollowUp(ctx: ControllerContext, item: HistoryAction) {
  const s = ctx.store.getState();
  const text = item.text.trim();
  if (!text) return;
  ctx.store.setState({
    composerDraft: [s.composerDraft.trimEnd(), text].filter(Boolean).join("\n\n"),
    composerDraftNonce: s.composerDraftNonce + 1,
  });
  replaceHistoryAction(ctx, item);
}

async function revise(ctx: ControllerContext, s: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  const target = submissionTarget(s, item);
  if (!target) return;
  if (target.cli !== item.toolId || target.revision !== item.revision || !matchesPrompt(s, item))
    return replaceHistoryAction(ctx, item, { error: "changed" });
  replaceHistoryAction(ctx, item, { pending: true, error: undefined });
  try {
    const request = revisionRequest(s, item, target);
    assertTargetModel(ctx, sid, request, true);
    await sendWithReceipt(ctx, sid, item.id, request);
    await confirmHistoryReceipt(ctx, item);
  } catch (err) {
    let error: HistoryAction["error"] = "failed";
    if (isClefRpcError(err) && err.reason === "HISTORY_CHANGED") error = "changed";
    if (ctx.store.getState().pendingReceipts[sid] === item.id) error = "uncertain";
    replaceHistoryAction(ctx, item, { pending: false, error });
    showErrorToast(ctx, err, ctx.i18n.t("web:history.editFailed"));
  }
}
