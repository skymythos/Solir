import { fromBinary, TurnEventSchema, type SyncDelta } from "@solir/protocol";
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

export function applyTurnStarted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const ev = fromBinary(TurnEventSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, ev.sessionId);
  return updateSessionStreaming(state, sid, true);
}

export function applyTurnCompleted(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const ev = fromBinary(TurnEventSchema, delta.payload);
  const sid = resolveTurnSessionId(state, delta, ev.sessionId);
  const streamingPatch = updateSessionStreaming(state, sid, false);
  const toastMessage = resolveTurnToast(state, sid, ev.error);
  if (!ev.usage || Number(ev.usage.totalTokens) <= 0) {
    return { ...streamingPatch, toastMessage };
  }
  const inputTokens = Number(ev.usage.inputTokens);
  const cachedTokens = Number(ev.usage.cachedTokens);
  const outputTokens = Number(ev.usage.outputTokens);
  const usedTokens = Number(ev.usage.totalTokens);
  const contextWindow = Number(ev.usage.contextWindow);
  return {
    ...streamingPatch,
    toastMessage,
    usageBySession: {
      ...state.usageBySession,
      [sid]: {
        cli: ev.usage.cli || state.selectedCli,
        model: ev.usage.model || state.selectedModel,
        inputTokens,
        cachedTokens,
        outputTokens,
        usedTokens,
        contextWindow,
        source: "reported",
      },
    },
  };
}
