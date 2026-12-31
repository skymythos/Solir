import type { SessionSummary, SubagentActivityItem } from "@solir/protocol";
import {
  activityRun,
  canReturnDelivery,
  projectDelivery,
  projectEvidence,
  type ProjectEvidence,
  type ThreadDeliveryState,
} from "../types/threadDelivery";
import { localProjectMain, isLocalSession, type ProjectLocation } from "../types/threadPanel";
import type { ProjectThread } from "../types/threadAssignment";
import type { StaveState } from "./types";

function threadRow(child: SessionSummary, context: ProjectEvidence): ProjectThread {
  const activity = context.activities.get(child.id);
  return {
    id: child.id,
    title: activity?.role || child.title,
    requestRunId: activity?.requestRunIds?.at(-1) ?? "",
    child,
    activity,
    status: projectDelivery(child, context),
  };
}

function continued(
  task: SubagentActivityItem,
  child: SessionSummary,
  activity: SubagentActivityItem
) {
  const original = task.proposal?.childRunId;
  if (!original) return false;
  const run = activityRun(activity);
  if (run && original !== run) return true;
  return (
    !!child.latestRun?.runId && original !== child.latestRun.runId && activity.status !== "running"
  );
}

function suggestionRow(
  context: ProjectEvidence,
  task: SubagentActivityItem,
  child: SessionSummary | undefined
): ProjectThread | undefined {
  const proposal = task.proposal;
  if (!proposal || task.parentSessionId !== context.main.id) return;
  let activity = context.activities.get(task.childSessionId) ?? task;
  let status = suggestionStatus(task, context.main, child);
  if (child) status = projectDelivery(child, context);
  if (child && continued(task, child, activity)) {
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

function suggestionStatus(
  task: SubagentActivityItem,
  main: SessionSummary,
  child?: SessionSummary
): ProjectThread["status"] {
  if (task.childSessionId && !child) return "unavailable";
  if (task.status === "pending" && task.proposal?.epoch !== main.epoch) return "unavailable";
  return task.status;
}

const emptyActivities: readonly SubagentActivityItem[] = [];

export function projectThreads(
  state: ProjectLocation & ThreadDeliveryState & Pick<StaveState, "subagentsBySession">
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
  const context = projectEvidence(main, state);
  const rows: ProjectThread[] = [];
  const assigned = new Set<string>();
  for (const task of tasks) {
    const child = index.get(task.childSessionId);
    const row = suggestionRow(context, task, child);
    if (!row) continue;
    rows.push(row);
    if (row.status !== "continued") assigned.add(task.childSessionId);
  }
  for (const child of children) {
    if (!assigned.has(child.id)) rows.push(threadRow(child, context));
  }
  return rows;
}

export function threadResult(
  state: Pick<StaveState, "blockDescriptorsBySession" | "blocksById" | "streamingBySession">,
  row: ProjectThread
) {
  const child = row.child;
  if (!child || !canReturnDelivery(row.status) || state.streamingBySession[child.id]) return "";
  const runId = child.latestRun?.runId || activityRun(row.activity);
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
