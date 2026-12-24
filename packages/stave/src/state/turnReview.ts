import type { SessionSummary } from "@solir/protocol";
import type { WorkspaceTabDescriptor, TurnReference } from "./viewTypes";
import type { ToolOptions } from "./toolViews";
import { reviewKey } from "./toolViews";
import { canonicalFilePath } from "./fileDocuments";

export type { TurnReference } from "./viewTypes";
function validIdentity(text: unknown): text is string {
  return typeof text === "string" && text.trim().length > 0 && text.length <= 512;
}

function validLine(line: unknown): line is number | undefined {
  return (
    line === undefined || (typeof line === "number" && Number.isSafeInteger(line) && line >= 1)
  );
}

function parseTurn(value: unknown): TurnReference | undefined {
  if (!value || typeof value !== "object") return;
  const { sessionId, id, side, line } = value as Record<string, unknown>;
  if (!validIdentity(sessionId) || !validIdentity(id) || !validLine(line)) return;
  if (side !== undefined && side !== "before" && side !== "after") return;
  return parseVersion(value, { sessionId, id, side, line });
}

function parseVersion(value: object, ref: TurnReference): TurnReference | undefined {
  const { sessionId, id, side, line } = ref;
  const { commit, rootKey } = value as Record<string, unknown>;
  if (commit === undefined && rootKey === undefined) return { sessionId, id, side, line };
  if (commit !== true || !side || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) return;
  if (typeof rootKey !== "string" || !/^(?:[a-f0-9]{64})?$/.test(rootKey)) return;
  return { sessionId, id, side, line, commit, rootKey };
}

type SavedTab = {
  readonly turn?: unknown;
  readonly lastTurn?: unknown;
  readonly targetId?: unknown;
};
type ReviewField = Pick<WorkspaceTabDescriptor, "turn" | "lastTurn">;

function restoredSource(value: unknown, kind?: string): ReviewField | null {
  if (value === undefined || value === false) return {};
  if (value !== true || (kind && kind !== "diff")) return null;
  return { lastTurn: true };
}

export function parseTabReview(raw: SavedTab, kind?: string): ReviewField | null {
  if (raw.turn === undefined) return restoredSource(raw.lastTurn, kind);
  const turn = parseTurn(raw.turn);
  if (!turn || raw.lastTurn) return null;
  let expected = "diff";
  if (turn.side) {
    if (typeof raw.targetId !== "string" || !canonicalFilePath(raw.targetId)) return null;
    expected = "files";
  }
  if (kind && kind !== expected) return null;
  return { turn };
}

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
  if (run && ["done", "failed", "stopped"].includes(run.status))
    return { version: run.runId, turnId: run.runId };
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
