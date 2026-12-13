import {
  ContextUsageSchema,
  fromBinary,
  TurnEventSchema,
  type ContextUsage,
  type SyncDelta,
} from "@solir/protocol";
import type { StaveState } from "../state/store";

export function updateSessionStreaming(
  state: Pick<StaveState, "streamingBySession" | "activeSessionId">,
  sessionId: string,
  running: boolean
): Pick<StaveState, "streamingBySession" | "isStreaming"> {
  const nextStreaming = { ...state.streamingBySession };
  if (sessionId) {
    if (running) {
      nextStreaming[sessionId] = true;
    } else {
      delete nextStreaming[sessionId];
    }
  }
  return {
    streamingBySession: nextStreaming,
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
  if (!usage || Number(usage.totalTokens) <= 0) {
    return {};
  }
  return {
    usageBySession: {
      ...state.usageBySession,
      [sid]: {
        cli: usage.cli || state.selectedCli,
        model: usage.model || state.selectedModel,
        inputTokens: Number(usage.inputTokens),
        cachedTokens: Number(usage.cachedTokens),
        outputTokens: Number(usage.outputTokens),
        usedTokens: Number(usage.totalTokens),
        contextWindow: Number(usage.contextWindow),
        source: "reported",
      },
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
    ...buildUsagePatch(state, sid, ev.usage),
  };
}
