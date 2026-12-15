import type {
  AuditReceiptItem,
  CollaborationModeName,
  DagSnapshotSummary,
  GuardianPolicyState,
  InlineDiffReviewNote,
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
  readonly reviewNotesByProjectId: Readonly<Record<string, readonly InlineDiffReviewNote[]>>;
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
  reviewNotesByProjectId: {},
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
