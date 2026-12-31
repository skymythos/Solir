import { useSlice } from "../../primitives/StaveContext";
import type { AuthoritativeApprovalRecord } from "@solir/stave";
import type { SessionSummary, SubagentActivityItem } from "@solir/protocol";

export function workerRun(item: SubagentActivityItem) {
  return item.proposal?.childRunId ?? item.runId;
}

export function working(item: SubagentActivityItem) {
  return item.status === "running" || item.status === "waiting_approval";
}

function belongsToBatch(task: SubagentActivityItem, run: string | undefined, since: number) {
  if (!task.childSessionId || !workerRun(task)) return false;
  if (working(task)) return true;
  if (since && Date.parse(task.updatedAt) < since) return false;
  if (!run || !task.proposal) return true;
  return task.runId === run || task.proposal.requestRunId === run;
}

function matchesChild(
  parent: SessionSummary,
  child: SessionSummary | undefined,
  task: SubagentActivityItem
) {
  if (!child || child.parentSessionId !== parent.id || child.projectId !== parent.projectId)
    return false;
  if (child.archived || child.sideChat || task.parentSessionId !== parent.id) return false;
  if (!sameWorkspace(parent, child)) return false;
  const run = child.latestRun?.runId;
  return !run || run === workerRun(task);
}

export function sameWorkspace(parent: SessionSummary, child: SessionSummary) {
  return !child.workspaceId || child.workspaceId === (parent.workspaceId || parent.id);
}

function workerBatch(
  parent: SessionSummary,
  sessions: readonly SessionSummary[],
  tasks: readonly SubagentActivityItem[],
  since: number
) {
  const children = new Map(sessions.map((session) => [session.id, session]));
  const assigned = new Map<string, SubagentActivityItem>();
  const linked = new Map(
    tasks
      .filter((task) => task.proposal && task.parentSessionId === parent.id)
      .map((task) => [task.childSessionId, task.proposal])
  );
  for (const task of tasks) {
    const id = task.childSessionId;
    if (!belongsToBatch(task, parent.latestRun?.runId, since)) continue;
    if (!matchesChild(parent, children.get(id), task)) continue;
    if (!task.proposal && linked.get(id)?.childRunId === task.runId) continue;
    assigned.set(id, task);
  }
  return [...assigned.values()];
}

export function withDecisions(
  tasks: readonly SubagentActivityItem[],
  approvals: readonly AuthoritativeApprovalRecord[],
  projectId: string | null
) {
  const pending = approvals.filter((a) => a.status === "pending" && a.projectId === projectId);
  return tasks.map((task): SubagentActivityItem => {
    if (!working(task)) return task;
    if (!pending.some((a) => a.sessionId === task.childSessionId && a.taskId === workerRun(task)))
      return task;
    return { ...task, status: "waiting_approval" };
  });
}

export function useWorkerTasks() {
  const sid = useSlice((s) => s.activeSessionId);
  const subagents = useSlice((s) => s.subagentsBySession[s.activeSessionId]);
  const sessions = useSlice((s) => s.sessions);
  const latestPrompt = useSlice((s) => {
    if (!subagents?.length) return;
    return s.blockDescriptorsBySession[sid]?.findLast((row) => row.role === "user")?.createdAt;
  });
  const parent = sessions.find((session) => session.id === sid);
  const since = Date.parse(latestPrompt || "");
  const delegated =
    (parent && subagents?.length && workerBatch(parent, sessions, subagents, since)) || [];
  return { sid, delegated };
}
