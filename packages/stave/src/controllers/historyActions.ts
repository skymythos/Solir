import { allowNativePrediction } from "../state/promptPrediction";
import type { SessionSummary, StreamBlock } from "@solir/protocol";
import { parseNonEmptyTrimmed } from "../intents/parsePrimitives";
import type { ParsedIntentByKind } from "../intents";
import type { HistoryAction } from "../state/historyAction";
import type { StaveState } from "../state/store";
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
  const sid = state.activeSessionId;
  const item = state.historyActions[sid];
  if (item?.pending) return;
  const { action } = intent;
  if (isStart(action)) return begin(ctx, state, intent, action);
  if (!item || item.id !== intent.id) return;
  return continueAction(ctx, state, item, intent);
}

function isStart(action: Action["action"]): action is Mode {
  return action === "edit" || action === "retry" || action === "fork";
}

function begin(ctx: ControllerContext, state: StaveState, intent: Action, mode: Mode) {
  const item = state.historyActions[state.activeSessionId];
  if (item?.mode === "edit" && state.blocksById[item.blockId]?.content !== item.text)
    return ctx.showToast(ctx.i18n.t("web:history.finishEdit"));
  return openHistoryAction(ctx, state, mode, intent.blockId);
}

function matchesPrompt(state: StaveState, item: HistoryAction) {
  const prompt = state.blocksById[item.blockId];
  return (
    prompt?.sessionId === item.sessionId &&
    editable(prompt) &&
    prompt.meta?.eventSeq === item.eventSeq
  );
}

async function acceptNewer(ctx: ControllerContext, state: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  if (
    item.error === "changed" &&
    state.sessions.find((s) => s.id === sid)?.revision === item.revision
  )
    await loadSessionBlocks(ctx, sid, true);
  const current = ctx.store.getState();
  const target = current.sessions.find((s) => s.id === sid);
  if (validSource(target) && target.revision !== item.revision && matchesPrompt(current, item))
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
      return replaceHistoryAction(ctx, item, { text: intent.text ?? "" });
    case "followUp":
      return copyToFollowUp(ctx, item);
    case "reload":
      return checkReceipt(ctx, state, item);
    case "send":
      return revise(ctx, state, item);
  }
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

function validSource(session: SessionSummary | undefined): session is SessionSummary {
  return Boolean(
    session?.revision &&
    !session.archived &&
    !session.sshHostId &&
    session.executionEnv !== "remote"
  );
}
function editable(target: StreamBlock | undefined) {
  return target?.role === "user" && target.meta?.eventSeq && !target.id.startsWith("blk-steer-");
}
function openHistoryAction(
  ctx: ControllerContext,
  state: StaveState,
  mode: Mode,
  blockId?: string
) {
  const sid = state.activeSessionId;
  const session = state.sessions.find((s) => s.id === sid);
  const target = state.blocksById[blockId ?? ""];
  if (!validSource(session)) return;
  if (blockId && target?.sessionId !== sid) return;
  if (mode === "retry" && !editable(target)) return findPrompt(ctx, state, target);
  if (mode !== "fork" && !editable(target)) return;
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
  const item: HistoryAction = {
    mode,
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
function matchingPrompt(state: StaveState, sid: string, answer?: StreamBlock) {
  const turn = answer?.meta?.turnId;
  const ids = state.blockIdsBySession[sid] ?? [];
  const index = answer && ids.indexOf(answer.id);
  if (index === -1) return;
  return ids.slice(0, index).findLast((id) => {
    const b = state.blocksById[id];
    return editable(b) && (!turn || b?.meta?.turnId === turn);
  });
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
    const prompt = matchingPrompt(state, sid, answer);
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

function revisionMode(s: StaveState, session: SessionSummary) {
  let workspaceMode = s.composerMode;
  if (!session.projectId) workspaceMode = "discuss";
  if (workspaceMode === "coordinate" || (workspaceMode === "write" && !session.worktreePath))
    workspaceMode = "read";
  return workspaceMode;
}
function revisionRequest(s: StaveState, item: HistoryAction, session: SessionSummary) {
  const toolId = parseNonEmptyTrimmed(session.cli);
  if (!toolId) throw new Error("Missing session runtime");
  return {
    prompt: item.text.trim(),
    allowPrediction: allowNativePrediction(s, toolId),
    toolId,
    model: session.model ?? "",
    effort: session.effort ?? "",
    attachments: [...(s.blocksById[item.blockId]?.meta?.attachments ?? [])],
    attachmentNames: [...(s.blocksById[item.blockId]?.meta?.attachmentNames ?? [])],
    mountedSkills: [],
    mountedMcps: [],
    collaborationMode: s.collaborationMode,
    workspaceMode: revisionMode(s, session),
    agentProfileId: session.agentProfileId,
    expectedRevision: item.revision,
    replaceBlockId: item.blockId,
    replaceEventSeq: BigInt(item.eventSeq),
    keepResponses: item.mode === "retry",
  };
}

function canSubmit(s: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  return (
    item.mode !== "fork" &&
    item.error !== "changed" &&
    !s.streamingBySession[sid] &&
    !s.pendingReceipts[sid] &&
    !s.queuedBySession[sid]?.length &&
    Boolean(item.text.trim())
  );
}

async function revise(ctx: ControllerContext, s: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  const target = s.sessions.find((x) => x.id === sid);
  if (!validSource(target) || !canSubmit(s, item)) return;
  if (target.revision !== item.revision || !matchesPrompt(s, item))
    return replaceHistoryAction(ctx, item, { error: "changed" });
  replaceHistoryAction(ctx, item, { pending: true, error: undefined });
  try {
    await sendWithReceipt(ctx, sid, item.id, revisionRequest(s, item, target));
    await confirmHistoryReceipt(ctx, item);
  } catch (err) {
    let error: HistoryAction["error"] = "failed";
    if (isClefRpcError(err) && err.reason === "HISTORY_CHANGED") error = "changed";
    if (ctx.store.getState().pendingReceipts[sid] === item.id) error = "uncertain";
    replaceHistoryAction(ctx, item, { pending: false, error });
    showErrorToast(ctx, err, ctx.i18n.t("web:history.editFailed"));
  }
}
