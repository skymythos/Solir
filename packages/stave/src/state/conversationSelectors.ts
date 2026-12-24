import type { StaveState } from "./types";
import { resolvedTargetEnv } from "./connectorSelectors";
export function supportsChatMemory(state: StaveState) {
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  return (
    (session?.cli ?? state.selectedCli) === "codex" &&
    resolvedTargetEnv(state) === "local" &&
    !session?.archived &&
    !session?.sshHostId
  );
}
function selectable(
  s: import("@solir/protocol").SessionSummary | undefined
): s is import("@solir/protocol").SessionSummary {
  return !!s?.revision && !s.archived && !s.sshHostId && s.executionEnv !== "remote";
}
export function responseState(state: StaveState, id: string) {
  const session = state.sessions.find((s) => s.id === id);
  if (!selectable(session)) return "hidden";
  if (state.responsePicking[id]) return "picking";
  if (
    session.goal?.status === "active" ||
    state.pendingReceipts[id] ||
    state.streamingBySession[id] ||
    state.queuedBySession[id]?.length ||
    state.historyActions[id]
  )
    return "busy";
  return "ready";
}
