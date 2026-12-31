import type { SessionSummary, SubagentActivityItem } from "@solir/protocol";
import type { ThreadDelivery } from "./threadDelivery";
import type { ProjectThreadView, ThreadChoice } from "./threadPanel";

export const threadNoteLimit = 4096;
export interface ProjectThread {
  readonly id: string;
  readonly title: string;
  readonly requestRunId: string;
  readonly activity?: SubagentActivityItem;
  readonly suggestion?: SubagentActivityItem;
  readonly child?: SessionSummary;
  readonly status: ThreadDelivery | "unavailable" | "continued";
}

export function currentAssignment(rows: readonly ProjectThread[], id: string) {
  const row = rows.find((r) => r.id === id);
  if (row?.status !== "continued" || !row.child) return row;
  return rows.find((r) => r.child?.id === row.child?.id && r.status !== "continued");
}

export function compatibleAssignments(rows: readonly ProjectThread[]) {
  if (!rows.length || !rows[0]?.requestRunId) return false;
  if (new Set(rows.map((row) => row.id)).size !== rows.length) return false;
  if (new Set(rows.map((row) => row.requestRunId)).size !== 1) return false;
  const targets = rows.map((row) => row.suggestion?.proposal?.targetSessionId).filter(Boolean);
  return new Set(targets).size === targets.length;
}

export function readyToStart(row: ProjectThread) {
  const task = row.suggestion;
  return row.status === "pending" && !!task?.runId && task.runId === row.requestRunId;
}

export function threadChoice(view: ProjectThreadView, task: SubagentActivityItem): ThreadChoice {
  const override = view.choices[task.id];
  if (override) return override;
  const defaults = view.defaults;
  if (!task.proposal?.targetSessionId && defaults && defaults.toolId === task.toolId)
    return { model: defaults.model, effort: defaults.effort, note: "" };
  return { model: task.model, effort: task.proposal?.effort ?? "", note: "" };
}
