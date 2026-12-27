import { turnStatus, type SessionSummary } from "@solir/protocol";
import type { WorkspaceTabDescriptor, TurnReference } from "../types/workspace";
import type { ToolOptions } from "../types/toolOptions";
import { reviewKey } from "./toolViews";
import { parseTabReview } from "../types/workspace";

const reviewableStates = new Set<string>([turnStatus.done, turnStatus.failed, turnStatus.stopped]);
export type { TurnReference } from "../types/workspace";
const prefix = "solir-turn:";
export function detachedReviewTarget(tab: WorkspaceTabDescriptor) {
  if (!tab.turn && !tab.lastTurn) return tab.targetId;
  return (
    prefix + JSON.stringify({ turn: tab.turn, lastTurn: tab.lastTurn, targetId: tab.targetId })
  );
}

export function parseReviewTarget(value?: string, kind?: string) {
  if (!value?.startsWith(prefix)) return;
  try {
    const raw = JSON.parse(value.slice(prefix.length)) as Record<string, unknown>;
    if (raw.targetId !== undefined && typeof raw.targetId !== "string") return null;
    const review = parseTabReview(raw, kind);
    if (!review?.turn && !review?.lastTurn) return null;
    return { ...review, targetId: raw.targetId };
  } catch {
    return null;
  }
}

function selectedSource(options: ToolOptions, tab?: WorkspaceTabDescriptor) {
  if (tab?.turn) return "turn";
  if (tab?.lastTurn) return "last-turn";
  return options.source ?? "session";
}

function reviewVersion(
  source: ToolOptions["source"],
  turn?: TurnReference,
  run?: SessionSummary["latestRun"]
) {
  if (source === "turn")
    return { version: JSON.stringify([turn?.sessionId, turn?.id]), turnId: turn?.id };
  if (source !== "last-turn") return { version: "", turnId: undefined };
  if (run && reviewableStates.has(run.status)) return { version: run.runId, turnId: run.runId };
  return { version: "previous", turnId: undefined };
}

export function reviewSelection(
  options: ToolOptions,
  tab?: WorkspaceTabDescriptor,
  run?: SessionSummary["latestRun"]
) {
  const source = selectedSource(options, tab);
  const { version, turnId } = reviewVersion(source, tab?.turn, run);
  const key = reviewKey({ ...options, source }) + version;
  const snapshot = source === "turn" || source === "last-turn" || source === "commit";
  return { source, turnId, key, snapshot, historical: snapshot || !!options.repository };
}
