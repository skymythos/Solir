import { turnStatus, type SessionSummary, type TurnEvent } from "@solir/protocol";
import type { StaveState } from "../state/types";

const openRunStates = new Set<string>([
  turnStatus.accepted,
  turnStatus.waitingApproval,
  turnStatus.running,
  turnStatus.stopping,
  turnStatus.finishing,
  turnStatus.unknown,
]);

export function runOpen(status: string) {
  return openRunStates.has(status);
}

export function stopState(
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
