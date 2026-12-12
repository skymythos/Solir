import type { SessionSummary, SessionThreadSummary, WorkspaceProject } from "@solir/protocol";
import type { AuthoritativeApprovalRecord } from "@solir/stave";

export type ThreadFilterCategory = "all" | "attention" | "running" | "review" | "done" | "archived";

export type KanbanColumnId = "attention" | "running" | "review" | "done";

export const KANBAN_COLUMNS: readonly KanbanColumnId[] = ["attention", "running", "review", "done"];

export const THREAD_FILTER_ORDER: readonly ThreadFilterCategory[] = [
  "all",
  "attention",
  "running",
  "review",
  "done",
  "archived",
];

export interface EnrichedThreadItem {
  readonly session: SessionSummary;
  readonly telemetry: SessionThreadSummary | undefined;
  readonly status: string;
  readonly column: KanbanColumnId;
  readonly branchLabel: string;
  readonly diffText: string;
  readonly added: number;
  readonly deleted: number;
  readonly diffFileCount: number;
  readonly hasChanges: boolean;
  readonly pendingApprovalId: string | undefined;
  readonly pendingApprovalTitle: string | undefined;
  readonly isRunning: boolean;
  readonly isWorktree: boolean;
  readonly isArchived: boolean;
}

export type ThreadFilterCounts = Readonly<Record<ThreadFilterCategory, number>>;

function resolveMainSessionId(
  project: WorkspaceProject,
  projSessions: readonly SessionSummary[]
): string | undefined {
  if (project.mainSessionId) {
    const match = projSessions.find((s) => s.id === project.mainSessionId);
    if (match) return match.id;
  }
  const fallback = projSessions.find((s) => !s.parentSessionId && s.worktreeMode !== "worktree");
  return fallback?.id;
}

export function collectProjectThreadSessions(
  project: WorkspaceProject,
  sessions: readonly SessionSummary[]
): readonly SessionSummary[] {
  const projSessions = sessions.filter((s) => s.projectId === project.id);
  const mainId = resolveMainSessionId(project, projSessions);
  return projSessions
    .filter((s) => s.id !== mainId)
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function resolveThreadStatus(
  running: boolean,
  hasPendingApproval: boolean,
  telemetry: SessionThreadSummary | undefined
): string {
  if (telemetry?.status === "failed" || telemetry?.status === "stopped") return telemetry.status;
  if (hasPendingApproval) return "waiting_approval";
  if (running) return "running";
  if (telemetry?.status) return telemetry.status;
  return "done";
}

function resolveKanbanColumn(status: string, hasChanges: boolean): KanbanColumnId {
  if (status === "waiting_approval" || status === "failed" || status === "interrupted") {
    return "attention";
  }
  if (status === "running") {
    return "running";
  }
  if (hasChanges) {
    return "review";
  }
  return "done";
}

function indexPendingApprovals(
  approvalsById: Readonly<Record<string, AuthoritativeApprovalRecord>>
): ReadonlyMap<string, AuthoritativeApprovalRecord> {
  const bySession = new Map<string, AuthoritativeApprovalRecord>();
  for (const record of Object.values(approvalsById)) {
    if (record.status !== "pending" || !record.sessionId) continue;
    if (!bySession.has(record.sessionId)) {
      bySession.set(record.sessionId, record);
    }
  }
  return bySession;
}

function extractThreadDiffInfo(telemetry: SessionThreadSummary | undefined) {
  if (!telemetry) {
    return { added: 0, deleted: 0, diffFileCount: 0, diffText: "", hasChanges: false };
  }
  const diffText = telemetry.diffSummary ?? "";
  const { added, deleted, diffFileCount } = telemetry;
  const hasChanges = diffFileCount > 0 || added > 0 || deleted > 0 || diffText.length > 0;
  return { added, deleted, diffFileCount, diffText, hasChanges };
}

function resolveBranchLabel(
  isWorktree: boolean,
  sess: SessionSummary,
  telemetry: SessionThreadSummary | undefined
): string {
  if (!isWorktree) return "";
  return sess.branch || telemetry?.branch || "";
}

function enrichSingleThread(
  sess: SessionSummary,
  telemetry: SessionThreadSummary | undefined,
  pending: AuthoritativeApprovalRecord | undefined,
  streamingActive: boolean
): EnrichedThreadItem {
  const hasPendingApproval = Boolean(sess.pendingApproval || pending);
  const isRunning = streamingActive || telemetry?.status === "running";
  const status = resolveThreadStatus(isRunning, hasPendingApproval, telemetry);
  const diff = extractThreadDiffInfo(telemetry);
  const isWorktree = sess.worktreeMode === "worktree";
  return {
    session: sess,
    telemetry,
    status,
    column: resolveKanbanColumn(status, diff.hasChanges),
    branchLabel: resolveBranchLabel(isWorktree, sess, telemetry),
    ...diff,
    pendingApprovalId: pending?.id,
    pendingApprovalTitle: pending?.title,
    isRunning,
    isWorktree,
    isArchived: Boolean(sess.archived),
  };
}

export function buildEnrichedThreads(input: {
  readonly threads: readonly SessionSummary[];
  readonly telemetryMap: ReadonlyMap<string, SessionThreadSummary>;
  readonly streamingBySession: Readonly<Record<string, boolean>>;
  readonly approvalsById: Readonly<Record<string, AuthoritativeApprovalRecord>>;
}): readonly EnrichedThreadItem[] {
  const pendingBySession = indexPendingApprovals(input.approvalsById);
  return input.threads.map((sess) =>
    enrichSingleThread(
      sess,
      input.telemetryMap.get(sess.id),
      pendingBySession.get(sess.id),
      Boolean(input.streamingBySession[sess.id])
    )
  );
}

export function computeThreadFilterCounts(
  items: readonly EnrichedThreadItem[]
): ThreadFilterCounts {
  let all = 0;
  let attention = 0;
  let running = 0;
  let review = 0;
  let done = 0;
  let archived = 0;
  for (const item of items) {
    if (item.isArchived) {
      archived += 1;
      continue;
    }
    all += 1;
    if (item.column === "attention") attention += 1;
    if (item.column === "running") running += 1;
    if (item.column === "review") review += 1;
    if (item.column === "done") done += 1;
  }
  return { all, attention, running, review, done, archived };
}

function matchesSearchQuery(item: EnrichedThreadItem, needle: string): boolean {
  if (!needle) return true;
  if (item.session.title.toLowerCase().includes(needle)) return true;
  if (item.branchLabel.toLowerCase().includes(needle)) return true;
  if (item.session.cli.toLowerCase().includes(needle)) return true;
  return item.session.id.toLowerCase().includes(needle);
}

function matchesFilterCategory(item: EnrichedThreadItem, filter: ThreadFilterCategory): boolean {
  if (filter === "archived") return item.isArchived;
  if (item.isArchived) return false;
  if (filter === "all") return true;
  return item.column === filter;
}

export function filterEnrichedThreads(
  items: readonly EnrichedThreadItem[],
  filter: ThreadFilterCategory,
  rawQuery: string
): readonly EnrichedThreadItem[] {
  const needle = rawQuery.trim().toLowerCase();
  return items.filter(
    (item) => matchesFilterCategory(item, filter) && matchesSearchQuery(item, needle)
  );
}

export function groupThreadsByColumn(
  items: readonly EnrichedThreadItem[]
): Readonly<Record<KanbanColumnId, readonly EnrichedThreadItem[]>> {
  const attention: EnrichedThreadItem[] = [];
  const running: EnrichedThreadItem[] = [];
  const review: EnrichedThreadItem[] = [];
  const done: EnrichedThreadItem[] = [];
  for (const item of items) {
    if (item.column === "attention") attention.push(item);
    if (item.column === "running") running.push(item);
    if (item.column === "review") review.push(item);
    if (item.column === "done") done.push(item);
  }
  return { attention, running, review, done };
}

function padTwo(n: number): string {
  if (n < 10) return `0${n}`;
  return String(n);
}

export function formatCompactTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso.slice(5, 16).replace("T", " ");
  }
  const month = padTwo(d.getMonth() + 1);
  const day = padTwo(d.getDate());
  const hour = padTwo(d.getHours());
  const min = padTwo(d.getMinutes());
  return `${month}/${day} ${hour}:${min}`;
}

export function formatThreadRuntimeBadge(cli: string, model?: string, effort?: string): string {
  const parts: string[] = [];
  if (cli) parts.push(cli);
  if (model) parts.push(model);
  if (effort) parts.push(effort);
  return parts.join(" · ");
}
