import {
  ThreadPullRequestPhase,
  type CoordinationSettingsResponse,
  type SessionSummary,
  type SubagentActivityItem,
} from "@solir/protocol";
import { activityRun, canReturnDelivery, type ThreadDelivery } from "./threadDelivery";
import type { ProjectThreadView, ThreadChoice, ThreadResolutions } from "./threadPanel";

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
  if (!id) return;
  const row = rows.find((r) => r.id === id);
  if (row && row.status !== "continued") return row;
  const childId = row?.child?.id ?? id;
  return rows.find((r) => r.child?.id === childId && r.status !== "continued");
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

export function threadChoice(
  view: ProjectThreadView,
  task: SubagentActivityItem,
  defaults: CoordinationSettingsResponse["newThreads"]
): ThreadChoice {
  const override = view.choices[task.id];
  if (override) return override;
  if (!task.proposal?.targetSessionId && defaults && defaults.toolId === task.toolId)
    return { model: defaults.model, effort: defaults.effort, note: "" };
  return { model: task.model, effort: task.proposal?.effort ?? "", note: "" };
}

function assignmentRun(row: ProjectThread) {
  return row.child?.latestRun?.runId || activityRun(row.activity) || "";
}

export function resolutionTarget(row: ProjectThread) {
  if (
    !row.child ||
    row.child.latestRun?.error ||
    row.child.clusterId ||
    (!canReturnDelivery(row.status) && row.status !== "idle")
  )
    return;
  return {
    id: row.child.id,
    expectedVersion: row.child.threadResolution?.version ?? 0,
    runId: assignmentRun(row),
  };
}

function currentPullRequests(row: ProjectThread) {
  const child = row.child;
  if (!child?.boundPrUrls?.length || !child.threadPullRequests?.length) return;
  const target = resolutionTarget(row);
  if (!target?.runId || child.latestRun?.sessionId !== target.id) return;
  const urls = new Set(child.boundPrUrls);
  const current = child.threadPullRequests.filter(
    (pr) => pr.headSha && pr.runId === target.runId && urls.has(pr.url)
  );
  return { urls, current };
}

export function threadPullRequestState(row: ProjectThread) {
  const observation = currentPullRequests(row);
  if (!observation) return;
  const { current, urls } = observation;
  const phases = new Set(current.map((pr) => pr.phase));
  if (phases.has(ThreadPullRequestPhase.REVIEW)) return "review";
  if (new Set(current.map((pr) => pr.url)).size !== urls.size) return;
  phases.delete(ThreadPullRequestPhase.MERGED);
  if (!phases.size) return "merged";
  if (phases.size === 1 && phases.has(ThreadPullRequestPhase.LANDING)) return "landing";
}

const inactivityWindow = 7 * 24 * 60 * 60 * 1000;

function threadActivityTime(row: ProjectThread) {
  const sessionAt = Date.parse(row.child?.updatedAt ?? "");
  const reportAt = Date.parse(row.activity?.updatedAt ?? "");
  return Math.max(sessionAt || 0, reportAt || 0);
}

function currentResolution(row: ProjectThread, marks: ThreadResolutions | undefined) {
  if (!row.child) return;
  const saved = row.child.threadResolution;
  if (!saved) return marks?.[row.child.id];
  if (saved.resolved) return saved.runId;
  return { runId: saved.runId, reopenedAt: Number(saved.changedAtMs) };
}

export function retainSessionVersions(updated: SessionSummary, old?: SessionSummary) {
  if (!old) return updated;
  let head = updated;
  if ((old.goalVersion ?? 0) > (updated.goalVersion ?? 0))
    head = { ...updated, goal: old.goal, goalVersion: old.goalVersion };
  if ((old.threadResolution?.version ?? 0) > (updated.threadResolution?.version ?? 0))
    head = { ...head, threadResolution: old.threadResolution };
  return head;
}

export function threadResolved(
  row: ProjectThread,
  marks: ThreadResolutions | undefined,
  now: number
) {
  const target = resolutionTarget(row);
  if (!target) return false;
  const mark = currentResolution(row, marks);
  if (mark === target.runId) return true;
  let last = threadActivityTime(row);
  const reopened = typeof mark === "object" && mark.runId === target.runId;
  if (!reopened && threadPullRequestState(row) === "merged") return true;
  if (reopened) last = Math.max(last, mark.reopenedAt);
  return last > 0 && now - last >= inactivityWindow;
}
