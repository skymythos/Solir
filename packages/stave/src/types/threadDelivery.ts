import {
  turnStatus,
  type ApprovalItem,
  type ProjectConfigSummary,
  type SessionSummary,
  type SubagentActivityItem,
} from "@solir/protocol";
import { liveQuestion, type ProjectQuestions } from "./projectQuestions";
import { isLocalSession, currentSessionApproval } from "./threadPanel";

export type ThreadDelivery =
  | SubagentActivityItem["status"]
  | "stopping"
  | "waiting_input"
  | "inspect"
  | "no_changes"
  | "review"
  | "verified"
  | "idle";

type Change = NonNullable<SessionSummary["verifiedChange"]>;
type Source = NonNullable<Change["sources"]>[number];

export interface ThreadDeliveryState extends ProjectQuestions {
  readonly subagentsBySession?: Readonly<Record<string, readonly SubagentActivityItem[]>>;
  readonly streamingBySession?: Readonly<Record<string, boolean>>;
  readonly projectConfig?: ProjectConfigSummary | null;
  readonly approvalsById?: Readonly<Record<string, ApprovalItem>>;
}

function childActivities(main: SessionSummary, state: ThreadDeliveryState) {
  const activities = new Map<string, SubagentActivityItem>();
  for (const item of state.subagentsBySession?.[main.id] ?? []) {
    if (item.parentSessionId !== main.id || !item.childSessionId) continue;
    const previous = activities.get(item.childSessionId);
    if (!item.proposal || !previous || previous.proposal) activities.set(item.childSessionId, item);
  }
  return activeReports(activities, state.sessions);
}

function activeReports(
  items: Map<string, SubagentActivityItem>,
  sessions: readonly SessionSummary[]
) {
  if (!items.size) return items;
  for (const child of sessions) {
    const item = items.get(child.id);
    if (item && followsReadOnlyResult(child, item)) items.delete(child.id);
  }
  return items;
}

function followsReadOnlyResult(child: SessionSummary, item: SubagentActivityItem) {
  if (child.worktreeMode !== "direct" || child.worktreePath || !child.parentSessionId) return false;
  return newReply(child, activityRun(item)) && completedRead(item);
}

function newReply(child: SessionSummary, run: string | undefined) {
  const latest = child.latestRun;
  if (!run || !latest?.runId || run === latest.runId) return false;
  return latest.sessionId === child.id && latest.status === turnStatus.done && !latest.error;
}

function completedRead(item: SubagentActivityItem) {
  if (item.status !== "completed" || item.needsInspection || item.deliveryError) return false;
  return (
    !item.expectsChanges &&
    !item.proposal?.useWorktree &&
    !item.emptyDelivery &&
    !item.changedFiles?.length
  );
}

function sameScope(main: SessionSummary, child: SessionSummary) {
  if (
    child.id === main.id ||
    child.projectId !== main.projectId ||
    !isLocalSession(child) ||
    child.sideChat
  )
    return false;
  if (main.verifiedChange?.manualBranch) return !child.parentSessionId;
  return child.parentSessionId === main.id;
}

function sourceMatches(source: Source, main: SessionSummary, child: SessionSummary) {
  if (!source.baselineRevision || !source.runId || !source.patchSha256 || !source.reviewRevision)
    return false;
  return (
    sameScope(main, child) &&
    child.baselineRevision === source.baselineRevision &&
    child.latestRun?.runId === source.runId &&
    child.latestRun.sessionId === child.id &&
    child.latestRun.status === turnStatus.done
  );
}

function completeChange(change: Change) {
  return !!(
    change.commit &&
    change.check &&
    change.verificationRunId &&
    change.verifyScriptSha256 &&
    change.targetHead &&
    change.branch &&
    change.targetBranch
  );
}

function currentCheck(main: SessionSummary, change: Change, state: ThreadDeliveryState) {
  if (!completeChange(change)) return false;
  const config = state.projectConfig;
  if (!config?.found || config.projectId !== main.projectId) return false;
  if (
    config.verificationRunId !== change.verificationRunId ||
    config.verifiedCommit !== change.commit
  )
    return false;
  const script = config.namedScripts.find((entry) => entry.name === "verify");
  return script?.contentSha256 === change.verifyScriptSha256;
}

function completeSources(change: Change) {
  const sources = change.sources;
  if (!sources?.length) return change.manualBranch === true;
  if (!change.files.length || (change.manualBranch && sources.length > 1)) return false;
  return new Set(sources.map((source) => source.threadId)).size === sources.length;
}

export function verificationCurrent(main: SessionSummary, state: ThreadDeliveryState) {
  const change = main.verifiedChange;
  if (!change || !isLocalSession(main) || !currentCheck(main, change, state)) return false;
  if (!completeSources(change)) return false;
  if (!change.sources?.length) return true;
  const children = new Map(state.sessions.map((session) => [session.id, session]));
  const activities = childActivities(main, state);
  return change.sources.every((source) => {
    const child = children.get(source.threadId);
    if (!child || !sourceMatches(source, main, child)) return false;
    const status = childDelivery(child, activities.get(child.id), state);
    if (change.manualBranch) return status === "completed";
    return status === "review";
  });
}

export function projectEvidence(main: SessionSummary, state: ThreadDeliveryState) {
  const activities = childActivities(main, state);
  let verified: ReadonlySet<string> | undefined;
  if (verificationCurrent(main, state))
    verified = new Set(main.verifiedChange?.sources?.map((source) => source.threadId));
  return { main, state, activities, verified };
}

export type ProjectEvidence = ReturnType<typeof projectEvidence>;

const liveTurn = new Map<string, ThreadDelivery>([
  [turnStatus.stopping, "stopping"],
  [turnStatus.unknown, "inspect"],
  [turnStatus.stopped, "interrupted"],
  [turnStatus.interrupted, "interrupted"],
  [turnStatus.failed, "failed"],
]);

function approvalPending(child: SessionSummary, state: ThreadDeliveryState, run?: string) {
  if (child.pendingApproval || child.latestRun?.status === turnStatus.waitingApproval) return true;
  return Object.values(state.approvalsById ?? {}).some((item) =>
    currentSessionApproval(child, item, run)
  );
}

function runtimeState(
  child: SessionSummary,
  state: ThreadDeliveryState,
  run?: string
): ThreadDelivery {
  const status = child.latestRun?.status ?? "";
  const phase = liveTurn.get(status);
  if (approvalPending(child, state, run)) return "waiting_approval";
  const stop = state.stopBySession?.[child.id];
  if (stop === "recheck") return "inspect";
  if (stop) return stop;
  if (phase) return phase;
  if (liveQuestion(child, state)) return "waiting_input";
  return executionStatus(status, state.streamingBySession?.[child.id]);
}

function executionStatus(status: string, streaming?: boolean): ThreadDelivery {
  if (streaming || (status && status !== turnStatus.done)) return "running";
  if (status === turnStatus.done) return "completed";
  return "idle";
}

export function activityRun(item: SubagentActivityItem | undefined) {
  if (!item) return;
  return item.proposal?.childRunId ?? item.runId;
}

function resultState(child: SessionSummary, item: SubagentActivityItem): ThreadDelivery {
  const run = activityRun(item);
  const latest = child.latestRun?.runId;
  if (run && latest && run !== latest) return "inspect";
  if (item.status === "running" || item.status === "waiting_approval") return item.status;
  if (item.status === "interrupted" || item.status === "pending") return item.status;
  return finishedDelivery(item, !!run && run === latest);
}

function finishedDelivery(item: SubagentActivityItem, current: boolean): ThreadDelivery {
  const edit = item.expectsChanges || item.proposal?.useWorktree;
  if (item.emptyDelivery) return emptyDeliveryState(item, current);
  if (item.status === "failed" || item.deliveryError) return "failed";
  if (!edit) return "completed";
  if (!current || !item.changedFiles?.length) return "inspect";
  return "review";
}

function emptyDeliveryState(item: SubagentActivityItem, current: boolean): ThreadDelivery {
  if (!item.expectsChanges && !item.proposal?.useWorktree) return "inspect";
  if (!current || item.changedFiles?.length) return "inspect";
  return "no_changes";
}

function missingReport(child: SessionSummary, runtime: ThreadDelivery): ThreadDelivery {
  if (runtime === "completed" && child.parentSessionId && child.worktreeMode === "worktree")
    return "inspect";
  return runtime;
}

function childDelivery(
  child: SessionSummary,
  activity: SubagentActivityItem | undefined,
  state: ThreadDeliveryState
): ThreadDelivery {
  const runtime = runtimeState(child, state, activityRun(activity));
  if (runtime === "waiting_approval") return runtime;
  if (runtime === "stopping" || runtime === "waiting_input") return runtime;
  if (activity?.needsInspection) return "inspect";
  if (runtime !== "idle" && runtime !== "completed") return runtime;
  if (!activity) return missingReport(child, runtime);
  return resultState(child, activity);
}

export function projectDelivery(child: SessionSummary, evidence: ProjectEvidence): ThreadDelivery {
  const status = childDelivery(child, evidence.activities.get(child.id), evidence.state);
  if (status === "review" && evidence.verified?.has(child.id)) return "verified";
  return status;
}

export function overviewDelivery(
  child: SessionSummary,
  evidence: ProjectEvidence | undefined,
  fallback: string
) {
  if (
    !evidence ||
    child.parentSessionId !== evidence.main.id ||
    child.projectId !== evidence.main.projectId
  )
    return fallback;
  const status = projectDelivery(child, evidence);
  if (status === "idle") return fallback;
  if (status === "completed") return turnStatus.done;
  return status;
}

export function currentChildActivity(child: SessionSummary, state: ThreadDeliveryState) {
  if (!child.parentSessionId || child.sideChat || !isLocalSession(child)) return;
  const items = state.subagentsBySession?.[child.parentSessionId];
  const same = (item: SubagentActivityItem) =>
    item.parentSessionId === child.parentSessionId && item.childSessionId === child.id;
  const item = items?.findLast((task) => same(task) && !task.proposal) ?? items?.findLast(same);
  if (item && !followsReadOnlyResult(child, item)) return item;
}

export function sidebarDelivery(child: SessionSummary, state: ThreadDeliveryState) {
  if (!child.parentSessionId || child.sideChat || !isLocalSession(child)) return;
  return childDelivery(child, currentChildActivity(child, state), state);
}

export function canReturnDelivery(status: ThreadDelivery | "unavailable" | "continued") {
  return status === "completed" || status === "verified" || status === "review";
}
