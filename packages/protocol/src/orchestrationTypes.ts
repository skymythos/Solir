export interface VerifiedChangeSummary {
  readonly verificationRunId?: string;
  readonly manualBranch?: boolean;
  readonly verifyScriptSha256?: string;
  readonly sources?: readonly {
    readonly threadId: string;
    readonly runId: string;
    readonly baselineRevision: string;
    readonly patchSha256: string;
    readonly reviewRevision?: string;
  }[];
  readonly branch: string;
  readonly commit: string;
  readonly targetBranch: string;
  readonly targetHead?: string;
  readonly files: readonly string[];
  readonly check: string;
}

export type AuditRiskLevelName = "low" | "medium" | "high" | "critical";

export type SubagentStatusName =
  | "pending"
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "interrupted";

export type PlanStepStatusName = "pending" | "in_progress" | "completed" | "blocked";

export type DagTaskStatusName =
  | "blocked"
  | "ready"
  | "running"
  | "waiting_gate"
  | "completed"
  | "failed";

export type TrustEntryKindName =
  | "workspace_setup"
  | "lifecycle_hook"
  | "plugin_manifest"
  | "approval";

export type TrustEntryStatusName = "untrusted" | "trusted" | "modified" | "revoked";

export type GuardianDecisionName = "low_risk_allow" | "escalate_human" | "deny";

export type QueueMutationKindName = "enqueue" | "update" | "reorder" | "remove" | "clear";

export type TurnForkWorktreeMode = "current" | "same_worktree" | "new_worktree";

export interface QueuedMessageItem {
  readonly toolId?: string;
  readonly workspaceMode?: string;
  readonly runId?: string;
  readonly uncertain?: boolean;
  readonly id: string;
  readonly sessionId: string;
  readonly prompt: string;
  readonly model: string;
  readonly effort: string;
  readonly attachments: readonly string[];
  readonly attachmentNames?: readonly string[];
  readonly position: number;
  readonly createdAt: string;
}

export interface SubagentActivityItem {
  readonly expectsChanges?: boolean;
  readonly needsInspection?: boolean;
  readonly requestRunIds?: readonly string[];
  readonly emptyDelivery?: boolean;
  readonly deliveryError?: string;
  readonly proposal?: {
    readonly requestRunId: string;
    readonly childRunId: string;
    readonly effort: string;
    readonly useWorktree: boolean;
    readonly targetSessionId: string;
    readonly epoch: number;
  };
  readonly permission?: AgentPermission;
  readonly changedFiles?: readonly string[];
  readonly runId?: string;
  readonly id: string;
  readonly parentSessionId: string;
  readonly childSessionId: string;
  readonly role: string;
  readonly toolId: string;
  readonly model: string;
  readonly status: SubagentStatusName;
  readonly summary: string;
  readonly updatedAt: string;
  readonly prompt?: string;
  readonly output?: string;
  readonly startedAtUnixMs?: number;
  readonly durationMs?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly toolCalls?: readonly string[];
}

export interface PlanStepItem {
  readonly id: string;
  readonly title: string;
  readonly status: PlanStepStatusName;
}

export interface PlanGoalSnapshot {
  readonly sessionId: string;
  readonly objective: string;
  readonly steps: readonly PlanStepItem[];
  readonly updatedAt: string;
}

export interface DurableExitProofSummary {
  readonly exitCode: number;
  readonly outputSha256: string;
  readonly finishedAtUnixMs: number;
  readonly proven: boolean;
}

export interface DagTaskItem {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly prompt: string;
  readonly sessionId: string;
  readonly toolId: string;
  readonly dependsOn: readonly string[];
  readonly gateId: string;
  readonly status: DagTaskStatusName;
  readonly worktreeDrifted: boolean;
  readonly baseCommit: string;
  readonly useWorktree: boolean;
  readonly exitProof?: DurableExitProofSummary;
  readonly updatedAt: string;
}

export interface DecisionGateItem {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly prompt: string;
  readonly resolved: boolean;
  readonly approved: boolean;
  readonly resolvedBy: string;
  readonly resolvedAt: string;
}

export interface DagSnapshotSummary {
  readonly projectId: string;
  readonly tasks: readonly DagTaskItem[];
  readonly gates: readonly DecisionGateItem[];
  readonly revision: number;
}

export interface TrustLedgerItem {
  readonly id: string;
  readonly kind: TrustEntryKindName;
  readonly subjectPath: string;
  readonly contentSha256: string;
  readonly trustedSha256: string;
  readonly status: TrustEntryStatusName;
  readonly capabilities: readonly string[];
  readonly updatedAt: string;
}

export type AgentPermission = "ask" | "auto" | "full";
export interface GuardianPolicyState {
  readonly agentModes?: Readonly<Record<string, AgentPermission>>;
  readonly revision?: number;
  readonly enabled: boolean;
  readonly allowLowRiskWorkspaceReads: boolean;
  readonly allowLowRiskWorkspaceWrites: boolean;
}

export interface AuditReceiptItem {
  readonly receiptId: string;
  readonly sessionId: string;
  readonly projectId: string;
  readonly actionKind: string;
  readonly targetResource: string;
  readonly riskLevel: AuditRiskLevelName;
  readonly decision: GuardianDecisionName;
  readonly reviewer: string;
  readonly rationale: string;
  readonly serverStampHex: string;
  readonly createdAt: string;
}

export interface InlineDiffReviewNote {
  readonly lineStart?: number;
  readonly side?: "old" | "new";
  readonly id: string;
  readonly projectId: string;
  readonly filePath: string;
  readonly lineNumber: number | null;
  readonly lineText: string;
  readonly comment: string;
  readonly createdAt: string;
}

export interface WorktreeRecoveryNotice {
  readonly sessionId: string;
  readonly title: string;
  readonly branch: string;
  readonly baseCommit: string;
  readonly createdAt: string;
}
