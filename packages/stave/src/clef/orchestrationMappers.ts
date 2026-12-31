import {
  GuardianDecisionKind as PbGuardianDecisionKind,
  PlanStepStatus as PbPlanStepStatus,
  QueueMutationKind as PbQueueMutationKind,
  SubagentStatus as PbSubagentStatus,
  TrustEntryKind as PbTrustEntryKind,
  TrustEntryStatus as PbTrustEntryStatus,
  type AuditReceipt,
  type AuditReceiptItem,
  type GuardianDecisionName,
  type GuardianPolicy,
  type GuardianPolicyState,
  type PlanGoalSnapshot,
  type PlanGoalState,
  type PlanStep,
  type PlanStepItem,
  type PlanStepStatusName,
  type QueuedMessage,
  type QueuedMessageItem,
  type QueueMutationKindName,
  type SubagentActivity,
  type SubagentActivityItem,
  type SubagentStatusName,
  type TrustEntryKindName,
  type TrustEntryStatusName,
  type TrustLedgerEntry,
  type TrustLedgerItem,
} from "@solir/protocol";
import { mapRiskLevel } from "./mappers";

const SUBAGENT_STATUS_MAP: Readonly<Record<number, SubagentStatusName>> = {
  [PbSubagentStatus.PENDING]: "pending",
  [PbSubagentStatus.RUNNING]: "running",
  [PbSubagentStatus.WAITING_APPROVAL]: "waiting_approval",
  [PbSubagentStatus.COMPLETED]: "completed",
  [PbSubagentStatus.FAILED]: "failed",
  [PbSubagentStatus.INTERRUPTED]: "interrupted",
};

const PLAN_STEP_STATUS_MAP: Readonly<Record<number, PlanStepStatusName>> = {
  [PbPlanStepStatus.PENDING]: "pending",
  [PbPlanStepStatus.IN_PROGRESS]: "in_progress",
  [PbPlanStepStatus.COMPLETED]: "completed",
  [PbPlanStepStatus.BLOCKED]: "blocked",
};

const TRUST_ENTRY_KIND_MAP: Readonly<Record<number, TrustEntryKindName>> = {
  [PbTrustEntryKind.APPROVAL]: "approval",
  [PbTrustEntryKind.WORKSPACE_SETUP]: "workspace_setup",
  [PbTrustEntryKind.LIFECYCLE_HOOK]: "lifecycle_hook",
  [PbTrustEntryKind.PLUGIN_MANIFEST]: "plugin_manifest",
};

const TRUST_ENTRY_STATUS_MAP: Readonly<Record<number, TrustEntryStatusName>> = {
  [PbTrustEntryStatus.UNTRUSTED]: "untrusted",
  [PbTrustEntryStatus.TRUSTED]: "trusted",
  [PbTrustEntryStatus.MODIFIED]: "modified",
  [PbTrustEntryStatus.REVOKED]: "revoked",
};

const GUARDIAN_DECISION_MAP: Readonly<Record<number, GuardianDecisionName>> = {
  [PbGuardianDecisionKind.LOW_RISK_ALLOW]: "low_risk_allow",
  [PbGuardianDecisionKind.ESCALATE_HUMAN]: "escalate_human",
  [PbGuardianDecisionKind.DENY]: "deny",
};

const QUEUE_MUTATION_TO_PB: Readonly<Record<QueueMutationKindName, PbQueueMutationKind>> = {
  enqueue: PbQueueMutationKind.ENQUEUE,
  update: PbQueueMutationKind.UPDATE,
  reorder: PbQueueMutationKind.REORDER,
  remove: PbQueueMutationKind.REMOVE,
  clear: PbQueueMutationKind.CLEAR,
};

const TRUST_ENTRY_KIND_TO_PB: Readonly<Record<TrustEntryKindName, PbTrustEntryKind>> = {
  approval: PbTrustEntryKind.APPROVAL,
  workspace_setup: PbTrustEntryKind.WORKSPACE_SETUP,
  lifecycle_hook: PbTrustEntryKind.LIFECYCLE_HOOK,
  plugin_manifest: PbTrustEntryKind.PLUGIN_MANIFEST,
};

export function toPbQueueMutationKind(kind: QueueMutationKindName): PbQueueMutationKind {
  return QUEUE_MUTATION_TO_PB[kind];
}

export function toPbTrustEntryKind(kind: TrustEntryKindName): PbTrustEntryKind {
  return TRUST_ENTRY_KIND_TO_PB[kind];
}

export function mapQueuedMessage(pb: QueuedMessage): QueuedMessageItem {
  return {
    id: pb.id,
    sessionId: pb.sessionId,
    prompt: pb.prompt,
    model: pb.model,
    effort: pb.effort,
    attachments: [...pb.attachments],
    attachmentNames: optStringList(pb.attachmentNames),
    toolId: pb.followUp?.toolId,
    runId: pb.followUp?.runId,
    workspaceMode: pb.followUp?.workspaceMode,
    uncertain: pb.uncertain,
    position: pb.position,
    createdAt: pb.createdAt || new Date().toISOString(),
  };
}

function optPositiveNum(v: bigint): number | undefined {
  if (v <= 0n) return undefined;
  return Number(v);
}

function optStringList(items: readonly string[]): readonly string[] | undefined {
  if (items.length === 0) return undefined;
  return [...items];
}

function mapProposal(proposal: NonNullable<SubagentActivity["proposal"]>) {
  const { requestRunId, childRunId, effort, useWorktree, targetSessionId, epoch } = proposal;
  return { requestRunId, childRunId, effort, useWorktree, targetSessionId, epoch: Number(epoch) };
}

export function mapSubagentActivity(pb: SubagentActivity): SubagentActivityItem {
  return {
    id: pb.id,
    parentSessionId: pb.parentSessionId,
    proposal: pb.proposal && mapProposal(pb.proposal),
    childSessionId: pb.childSessionId,
    role: pb.role,
    toolId: pb.toolId,
    model: pb.model,
    status: SUBAGENT_STATUS_MAP[pb.status] ?? "pending",
    summary: pb.summary,
    updatedAt: pb.updatedAt || new Date().toISOString(),
    prompt: pb.prompt || undefined,
    output: pb.output || undefined,
    startedAtUnixMs: optPositiveNum(pb.startedAtUnixMs),
    durationMs: optPositiveNum(pb.durationMs),
    inputTokens: optPositiveNum(pb.inputTokens),
    outputTokens: optPositiveNum(pb.outputTokens),
    toolCalls: optStringList(pb.toolCalls),
    permission: parseAgentMode(pb.permission),
    runId: pb.runId || undefined,
    changedFiles: optStringList(pb.changedFiles),
    expectsChanges: pb.expectsChanges,
    needsInspection: pb.needsInspection,
    requestRunIds: optStringList(pb.requestRunIds),
    emptyDelivery: pb.emptyDelivery,
    deliveryError: pb.deliveryError || undefined,
  };
}

function mapPlanStep({ id, title, status }: PlanStep): PlanStepItem {
  return { id, title, status: PLAN_STEP_STATUS_MAP[status] ?? "pending" };
}

export function mapPlanGoal(pb: PlanGoalState): PlanGoalSnapshot {
  return {
    sessionId: pb.sessionId,
    objective: pb.objective,
    steps: pb.steps.map(mapPlanStep),
    updatedAt: pb.updatedAt || new Date().toISOString(),
  };
}

export function mapTrustLedgerEntry(pb: TrustLedgerEntry): TrustLedgerItem {
  return {
    id: pb.id,
    kind: TRUST_ENTRY_KIND_MAP[pb.kind] ?? "workspace_setup",
    subjectPath: pb.subjectPath,
    contentSha256: pb.contentSha256,
    trustedSha256: pb.trustedSha256,
    status: TRUST_ENTRY_STATUS_MAP[pb.status] ?? "untrusted",
    capabilities: [...pb.capabilities],
    updatedAt: pb.updatedAt || new Date().toISOString(),
  };
}

function parseAgentMode(mode: string) {
  if (mode === "ask" || mode === "auto" || mode === "full") return mode;
  return undefined;
}
export function mapGuardianPolicy(pb?: GuardianPolicy): GuardianPolicyState {
  if (!pb) {
    return {
      enabled: false,
      allowLowRiskWorkspaceReads: false,
      allowLowRiskWorkspaceWrites: false,
    };
  }
  return {
    agentModes: Object.fromEntries(
      Object.entries(pb.agentModes).map(([key, mode]) => [key, parseAgentMode(mode) ?? "ask"])
    ),
    revision: pb.revision,
    enabled: Boolean(pb.enabled),
    allowLowRiskWorkspaceReads: Boolean(pb.allowLowRiskWorkspaceReads),
    allowLowRiskWorkspaceWrites: Boolean(pb.allowLowRiskWorkspaceWrites),
  };
}

export function mapAuditReceipt(pb: AuditReceipt): AuditReceiptItem {
  return {
    receiptId: pb.receiptId,
    sessionId: pb.sessionId,
    projectId: pb.projectId,
    actionKind: pb.actionKind,
    targetResource: pb.targetResource,
    riskLevel: mapRiskLevel(pb.riskLevel),
    decision: GUARDIAN_DECISION_MAP[pb.decision] ?? "escalate_human",
    reviewer: pb.reviewer,
    rationale: pb.rationale,
    serverStampHex: pb.serverStampHex,
    createdAt: pb.createdAt || new Date().toISOString(),
  };
}
