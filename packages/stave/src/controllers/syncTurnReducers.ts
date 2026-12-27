import {
  turnStatus,
  ContextUsageSchema,
  fromBinary,
  RateLimitHitNoticeSchema,
  SessionSchema,
  SessionRevertedPayloadSchema,
  TurnEventSchema,
  type ContextUsage,
  type TurnEvent,
  type SessionSummary,
  type SyncDelta,
} from "@solir/protocol";
import { visibleSideChatId } from "../state/sessionView";
import { sessionUpdated } from "./sessionPurgeState";
import { mapSession, mapContextUsage, mapRateLimitHitNotice } from "../clef/mappers";
import { evictSessionBlocksPatch } from "../state/sessionHydration";
import type { StaveState } from "../state/types";

const openRunStates = new Set<string>([
  turnStatus.accepted,
  turnStatus.waitingApproval,
  turnStatus.running,
  turnStatus.stopping,
  turnStatus.finishing,
  turnStatus.unknown,
]);

export function updateSessionStreaming(
  state: Pick<StaveState, "streamingBySession" | "activeSessionId" | "stopBySession">,
  sessionId: string,
  running: boolean
): Pick<StaveState, "streamingBySession" | "isStreaming" | "stopBySession"> {
  const nextStreaming = { ...state.streamingBySession };
  let stopBySession = state.stopBySession;
  if (!running && stopBySession[sessionId]) {
    const pending = { ...stopBySession };
    delete pending[sessionId];
    stopBySession = pending;
  }
  if (sessionId) {
    if (running) {
      nextStreaming[sessionId] = true;
    } else {
      delete nextStreaming[sessionId];
    }
  }
  return {
    streamingBySession: nextStreaming,
    stopBySession,
    isStreaming: Boolean(nextStreaming[state.activeSessionId]),
  };
}

export function runOpen(status: string) {
  return openRunStates.has(status);
}

function stopState(
  status: string,
  pending: string | undefined
): "stopping" | "recheck" | undefined {
  if (pending || status === turnStatus.unknown) return "recheck";
  if (status === turnStatus.stopping) return "stopping";
  return undefined;
}

export function restoreRuns(
  sessions: readonly SessionSummary[],
  active: string,
  pending: StaveState["pendingReceipts"]
) {
  const streamingBySession: Record<string, boolean> = {};
  const stopBySession: Record<string, "stopping" | "recheck"> = {};
  for (const item of sessions) {
    const status = item.latestRun?.status ?? "";
    const action = stopState(status, pending[item.id]);
    if (action) stopBySession[item.id] = action;
    if (action || runOpen(status)) streamingBySession[item.id] = true;
  }
  return { streamingBySession, stopBySession, isStreaming: Boolean(streamingBySession[active]) };
}

function stalePhase(current: TurnEvent, ev: TurnEvent) {
  if (!runOpen(current.status)) return true;
  if (current.status === turnStatus.unknown) return ev.status !== turnStatus.stopped;
  if (current.status === turnStatus.stopping || current.status === turnStatus.finishing)
    return runOpen(ev.status) && ev.status !== turnStatus.unknown;
  return current.status !== turnStatus.accepted && ev.status === turnStatus.accepted;
}

export function staleRun(current: TurnEvent | undefined, ev: TurnEvent) {
  if (!current?.runId) return false;
  if (current.runId === ev.runId) return stalePhase(current, ev);
  return !ev.runId || (current.acceptedSeq > 0n && ev.acceptedSeq <= current.acceptedSeq);
}

export function runControls(state: StaveState, sid: string, status: string) {
  const action = stopState(status, state.pendingReceipts[sid]);
  const controls = updateSessionStreaming(state, sid, Boolean(action) || runOpen(status));
  if (!action) return controls;
  return { ...controls, stopBySession: { ...state.stopBySession, [sid]: action } };
}

export function projectRun(state: StaveState, ev: TurnEvent): Partial<StaveState> {
  const sid = ev.sessionId;
  const current = state.sessions.find((s) => s.id === sid)?.latestRun;
  if (!sid || staleRun(current, ev)) return {};
  const sessions = state.sessions.map((s) => {
    if (s.id !== sid) return s;
    return { ...s, latestRun: ev };
  });
  return { sessions, ...runControls(state, sid, ev.status) };
}

function resolveTurnSessionId(
  _state: StaveState,
  delta: SyncDelta,
  eventSessionId: string
): string {
  if (eventSessionId) return eventSessionId;
  if (delta.sessionId) return delta.sessionId;
  return "";
}

function resolveTurnToast(state: StaveState, sid: string, errMsg: string): string | null {
  if (errMsg) return errMsg;
  if (sid === state.activeSessionId) return null;
  return state.toastMessage;
}

function buildUsagePatch(
  state: StaveState,
  sid: string,
  usage: ContextUsage | undefined
): Pick<StaveState, "usageBySession"> | Record<string, never> {
  if (!usage || (Number(usage.totalTokens) <= 0 && !(usage.costUsd > 0))) {
    return {};
  }
  const session = state.sessions.find((s) => s.id === sid);
  if (!sid) return {};
  return {
    usageBySession: {
      ...state.usageBySession,
      [sid]: usageForSession(usage, session),
    },
  };
}

export function applyTurnStarted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const ev = fromBinary(TurnEventSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, ev.sessionId);
  return projectRun(state, { ...ev, sessionId: sid, status: ev.status || "running" });
}

export function applyUsageUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const usage = fromBinary(ContextUsageSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, "");
  return buildUsagePatch(state, sid, usage);
}

function clearRateLimitOnTurnSuccess(
  state: StaveState,
  sid: string,
  errMsg: string
): Pick<StaveState, "rateLimitHitBySession"> | Record<string, never> {
  if (errMsg || !state.rateLimitHitBySession[sid]) return {};
  const next = { ...state.rateLimitHitBySession };
  delete next[sid];
  return { rateLimitHitBySession: next };
}

export function applyRateLimitHit(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const notice = mapRateLimitHitNotice(fromBinary(RateLimitHitNoticeSchema, delta.payload));
  const sid = resolveTurnSessionId(state, delta, notice.sessionId);
  if (!sid) return {};
  return {
    rateLimitHitBySession: {
      ...state.rateLimitHitBySession,
      [sid]: { ...notice, sessionId: sid },
    },
  };
}

function completedSideChat(state: StaveState, sid: string) {
  if (
    sid === state.activeSessionId ||
    sid === visibleSideChatId(state) ||
    state.unreadBySession[sid]
  )
    return {};
  if (!state.sessions.some((row) => row.id === sid && row.sideChat && !row.archived)) return {};
  return { unreadBySession: { ...state.unreadBySession, [sid]: 1 } };
}
export function applyTurnCompleted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const ev = fromBinary(TurnEventSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, ev.sessionId);
  if (!sid || staleRun(state.sessions.find((s) => s.id === sid)?.latestRun, ev)) return {};
  const streamingPatch = projectRun(state, { ...ev, sessionId: sid, status: ev.status || "done" });
  const toastMessage = resolveTurnToast(state, sid, ev.error);
  const durationMs = Number(ev.durationMs);
  let turnDurationMsByTurnId = state.turnDurationMsByTurnId;
  if (ev.runId && durationMs > 0) {
    turnDurationMsByTurnId = { ...state.turnDurationMsByTurnId, [ev.runId]: durationMs };
  }
  return {
    ...streamingPatch,
    toastMessage,
    turnDurationMsByTurnId,
    ...completedSideChat(state, sid),
    ...clearRateLimitOnTurnSuccess(state, sid, ev.error),
    ...buildUsagePatch(state, sid, ev.usage),
  };
}

export function applySessionReverted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const payload = fromBinary(SessionRevertedPayloadSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, payload.sessionId);
  if (!sid) return {};
  const epoch = Number(payload.epoch);
  const current = state.sessions.find((s) => s.id === sid);
  if (payload.gitReverted && !payload.chatReverted) return {};
  if (epoch && current && epoch <= current.epoch) return {};
  return evictSessionBlocksPatch(state, sid, Math.max(0, Number(payload.revertedSeq)));
}

function usageForSession(usage: ContextUsage, session?: SessionSummary) {
  if (!session) return mapContextUsage(usage, "", "");
  return mapContextUsage(
    usage,
    session.latestRun?.toolId || session.cli,
    session.latestRun?.model || session.model || ""
  );
}

export function applySessionUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const sess = mapSession(fromBinary(SessionSchema, delta.payload));
  const old = state.sessions.find((s) => s.id === sess.id);
  if (!old) return replaceHead(state, sess);
  if (!sess.revision && !sess.latestRun)
    return sessionUpdated(state, {
      ...sess,
      epoch: old.epoch,
      lastSeq: old.lastSeq,
      revision: old.revision,
      latestRun: old.latestRun,
    });
  return projectSessionHead(state, old, sess);
}

export function projectSessionHead(state: StaveState, old: SessionSummary, sess: SessionSummary) {
  if (sess.epoch > old.epoch)
    return { ...evictSessionBlocksPatch(state, sess.id), ...replaceHead(state, sess) };
  if (sess.epoch < old.epoch || (sess.revision && sess.lastSeq < old.lastSeq)) return {};
  if (sess.latestRun && !staleRun(old.latestRun, sess.latestRun)) return replaceHead(state, sess);
  if (sess.latestRun && old.latestRun?.runId !== sess.latestRun.runId) return {};
  return sessionUpdated(state, { ...sess, latestRun: old.latestRun });
}

function replaceHead(state: StaveState, sess: SessionSummary) {
  return {
    ...sessionUpdated(state, sess),
    ...runControls(state, sess.id, sess.latestRun?.status ?? ""),
  };
}
