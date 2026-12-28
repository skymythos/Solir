import { turnStatus, type SessionSummary, type SubagentActivityItem } from "@solir/protocol";
import {
  localProjectMain,
  isLocalSession,
  type ProjectThreadView,
  type ThreadChoice,
  type ProjectLocation,
} from "../types/threadPanel";
import type { StaveState } from "./types";

export const projectBatchSize = 2;
export const threadNoteLimit = 4096;
export interface ProjectThread {
  readonly id: string;
  readonly title: string;
  readonly requestRunId: string;
  readonly activity?: SubagentActivityItem;
  readonly suggestion?: SubagentActivityItem;
  readonly child?: SessionSummary;
  readonly status: SubagentActivityItem["status"] | "unavailable" | "idle" | "continued";
}

const runStatus: Readonly<Record<string, ProjectThread["status"]>> = {
  [turnStatus.done]: "completed",
  [turnStatus.failed]: "failed",
  [turnStatus.waitingApproval]: "waiting_approval",
  [turnStatus.unknown]: "interrupted",
  [turnStatus.interrupted]: "interrupted",
  [turnStatus.stopped]: "interrupted",
};

function threadStatus(
  child: SessionSummary | undefined,
  activity?: SubagentActivityItem
): ProjectThread["status"] {
  if (!child && activity?.childSessionId) return "unavailable";
  if (!child) return activity?.status ?? "idle";
  return childStatus(child, activity);
}

function childStatus(
  child: SessionSummary,
  activity?: SubagentActivityItem
): ProjectThread["status"] {
  if (child.pendingApproval) return "waiting_approval";
  const status = child.latestRun?.status;
  if (status) return runStatus[status] ?? "running";
  return activity?.status ?? "idle";
}

function threadRow(child: SessionSummary, activity?: SubagentActivityItem): ProjectThread {
  return {
    id: activity?.id ?? child.id,
    title: activity?.role || child.title,
    requestRunId: activity?.runId ?? "",
    child,
    activity,
    status: threadStatus(child, activity),
  };
}

function suggestionRow(
  main: SessionSummary,
  task: SubagentActivityItem,
  child: SessionSummary | undefined,
  activity: SubagentActivityItem
): ProjectThread | undefined {
  const proposal = task.proposal;
  if (!proposal || task.parentSessionId !== main.id) return;
  let status = threadStatus(child, activity);
  if (status === "pending" && proposal.epoch !== main.epoch) status = "unavailable";
  if (child && activity !== task && proposal.childRunId && activity.runId !== proposal.childRunId) {
    status = "continued";
    activity = task;
  }
  return {
    id: task.id,
    title: task.role,
    requestRunId: proposal.requestRunId,
    child,
    activity,
    suggestion: task,
    status,
  };
}

const emptyActivities: readonly SubagentActivityItem[] = [];

export function projectThreads(
  state: ProjectLocation & Pick<StaveState, "subagentsBySession">
): ProjectThread[] {
  const main = localProjectMain(state);
  if (!main) return [];
  const tasks = state.subagentsBySession[main.id] ?? emptyActivities;
  const children = state.sessions.filter(
    (s) =>
      s.parentSessionId === main.id &&
      s.projectId === main.projectId &&
      isLocalSession(s) &&
      !s.sideChat
  );
  const index = new Map(children.map((s) => [s.id, s]));
  const linked = new Map(
    tasks
      .filter((task) => task.runId && task.childSessionId && !task.proposal)
      .map((task) => [task.childSessionId, task])
  );
  const rows: ProjectThread[] = [];
  const assigned = new Set<string>();
  for (const task of tasks) {
    const child = index.get(task.childSessionId);
    const row = suggestionRow(main, task, child, linked.get(task.childSessionId) ?? task);
    if (!row) continue;
    rows.push(row);
    if (row.status !== "continued") assigned.add(task.childSessionId);
  }
  for (const child of children) {
    if (!assigned.has(child.id)) rows.push(threadRow(child, linked.get(child.id)));
  }
  return rows;
}

export function threadResult(
  state: Pick<StaveState, "blockDescriptorsBySession" | "blocksById" | "streamingBySession">,
  row: ProjectThread
) {
  const child = row.child;
  if (!child || row.status !== "completed" || state.streamingBySession[child.id]) return "";
  const runId = child.latestRun?.runId;
  const blocks = state.blockDescriptorsBySession[child.id] ?? [];
  const answer = blocks.findLast(
    (entry) =>
      entry.role === "assistant" &&
      entry.kind === "text" &&
      !entry.streaming &&
      !entry.isError &&
      (!runId || entry.turnId === runId)
  );
  if (answer) return state.blocksById[answer.id]?.content.trim() ?? "";
  return fallbackReport(row, runId);
}

function fallbackReport(row: ProjectThread, runId?: string) {
  if (runId) return "";
  return row.activity?.output?.trim() ?? "";
}

export function currentAssignment(rows: readonly ProjectThread[], id: string) {
  const row = rows.find((r) => r.id === id);
  if (row?.status !== "continued" || !row.child) return row;
  return rows.find((r) => r.child?.id === row.child?.id && r.status !== "continued");
}

export function compatibleAssignments(rows: readonly ProjectThread[]) {
  if (!rows.length || rows.length > projectBatchSize) return false;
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
