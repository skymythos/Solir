import {
  ContextUsageSchema,
  fromBinary,
  RateLimitHitNoticeSchema,
  SessionRevertedPayloadSchema,
  TurnEventSchema,
  type ContextUsage,
  type SyncDelta,
} from "@solir/protocol";
import { mapContextUsage, mapRateLimitHitNotice } from "../clef/mappers";
import { evictSessionBlocksPatch, type StaveState } from "../state/store";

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

function resolveTurnSessionId(state: StaveState, delta: SyncDelta, eventSessionId: string): string {
  if (eventSessionId) return eventSessionId;
  if (delta.sessionId) return delta.sessionId;
  return state.activeSessionId;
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
  return {
    usageBySession: {
      ...state.usageBySession,
      [sid]: mapContextUsage(usage, state.selectedCli, state.selectedModel),
    },
  };
}

export function applyTurnStarted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const ev = fromBinary(TurnEventSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, ev.sessionId);
  return updateSessionStreaming(state, sid, true);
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

export function applyTurnCompleted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const ev = fromBinary(TurnEventSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, ev.sessionId);
  const streamingPatch = updateSessionStreaming(state, sid, false);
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
    ...clearRateLimitOnTurnSuccess(state, sid, ev.error),
    ...buildUsagePatch(state, sid, ev.usage),
  };
}

export function applySessionReverted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const payload = fromBinary(SessionRevertedPayloadSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, payload.sessionId);
  if (!sid) return {};
  return evictSessionBlocksPatch(state, sid, Math.max(0, Number(payload.revertedSeq)));
}
