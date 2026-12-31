import { upsertById } from "../types/entries";
import type {
  AuditReceiptItem,
  CollaborationModeName,
  DagSnapshotSummary,
  DagTaskItem,
  DecisionGateItem,
  GuardianPolicyState,
  PendingUserInputPrompt,
  PlanGoalSnapshot,
  QueuedMessageItem,
  SessionSearchHitSummary,
  SessionSummary,
  SubagentActivityItem,
  TrustLedgerItem,
  WorktreeRecoveryNotice,
} from "@solir/protocol";

export interface StaveOrchestrationState {
  readonly queuedBySession: Readonly<Record<string, readonly QueuedMessageItem[]>>;
  readonly subagentsBySession: Readonly<Record<string, readonly SubagentActivityItem[]>>;
  readonly planGoalBySession: Readonly<Record<string, PlanGoalSnapshot>>;
  readonly pendingUserInputBySession: Readonly<Record<string, PendingUserInputPrompt>>;
  readonly collaborationMode: CollaborationModeName;
  readonly dismissedPlanBlockIds: Readonly<Record<string, true>>;
  readonly dagByProjectId: Readonly<Record<string, DagSnapshotSummary>>;
  readonly trustLedger: readonly TrustLedgerItem[];
  readonly guardianPolicy: GuardianPolicyState;
  readonly auditReceipts: readonly AuditReceiptItem[];
  readonly worktreeRecoveryNotice: WorktreeRecoveryNotice | null;
  readonly sessionSearchQuery: string;
  readonly sessionSearchHits: readonly SessionSearchHitSummary[];
  readonly sessionSearchBusy: boolean;
}

export const INITIAL_ORCHESTRATION_STATE: StaveOrchestrationState = {
  queuedBySession: {},
  subagentsBySession: {},
  planGoalBySession: {},
  pendingUserInputBySession: {},
  collaborationMode: "default",
  dismissedPlanBlockIds: {},
  dagByProjectId: {},
  trustLedger: [],
  guardianPolicy: {
    enabled: false,
    allowLowRiskWorkspaceReads: false,
    allowLowRiskWorkspaceWrites: false,
  },
  auditReceipts: [],
  worktreeRecoveryNotice: null,
  sessionSearchQuery: "",
  sessionSearchHits: [],
  sessionSearchBusy: false,
};

export function clearUnreadEntry(
  unread: Readonly<Record<string, number>>,
  sessionId: string
): Readonly<Record<string, number>> {
  if (unread[sessionId] === undefined) return unread;
  const next = { ...unread };
  delete next[sessionId];
  return next;
}

export function buildWorktreeRecoveryNotice(
  session: SessionSummary | undefined
): WorktreeRecoveryNotice | null {
  if (!session) return null;
  if (session.worktreeMode !== "worktree" && !session.worktreePath) return null;
  return {
    sessionId: session.id,
    title: session.title,
    branch: session.branch ?? "",
    baseCommit: session.baseCommit ?? "",
    createdAt: new Date().toISOString(),
  };
}

type DagChange = { task: DagTaskItem } | { gate: DecisionGateItem };

export function dagSnapshotPatch(
  { dagByProjectId }: Pick<StaveOrchestrationState, "dagByProjectId">,
  snapshot: DagSnapshotSummary
) {
  const { projectId } = snapshot;
  const current = dagByProjectId[projectId];
  if (!projectId || (current && current.revision > snapshot.revision)) return {};
  const gates = new Map(snapshot.gates.map((gate) => [gate.id, gate]));
  for (const gate of current?.gates ?? []) {
    if (gate.resolved || !gates.has(gate.id)) gates.set(gate.id, gate);
  }
  const next = { ...snapshot, gates: [...gates.values()] };
  return { dagByProjectId: { ...dagByProjectId, [projectId]: next } };
}

function applyDagChange(snapshot: DagSnapshotSummary, change: DagChange): DagSnapshotSummary {
  if ("task" in change) return { ...snapshot, tasks: upsertById(snapshot.tasks, change.task) };
  if (change.gate.projectId !== snapshot.projectId) return snapshot;
  if (snapshot.gates.some((gate) => gate.id === change.gate.id && gate.resolved)) return snapshot;
  return { ...snapshot, gates: upsertById(snapshot.gates, change.gate) };
}

export function dagPatch(projectId: string, change: DagChange) {
  return ({ dagByProjectId }: Pick<StaveOrchestrationState, "dagByProjectId">) => {
    const snapshot = dagByProjectId[projectId] ?? { projectId, tasks: [], gates: [], revision: 0 };
    return { dagByProjectId: { ...dagByProjectId, [projectId]: applyDagChange(snapshot, change) } };
  };
}
