import {
  GuardianPolicySchema,
  type GuardianPolicyState,
  AuditReceiptSchema,
  DagSnapshotSchema,
  fromBinary,
  PlanGoalStateSchema,
  SessionQueueListResponseSchema,
  SubagentActivitySchema,
  SyncDeltaOp,
  type AuditReceiptItem,
  type SubagentActivityItem,
  type SyncDelta,
} from "@solir/protocol";
import {
  mapGuardianPolicy,
  mapAuditReceipt,
  mapDagSnapshot,
  mapPlanGoal,
  mapQueuedMessage,
  mapSubagentActivity,
} from "../clef/orchestrationMappers";
import type { StaveState } from "../state/store";

const MAX_AUDIT_RECEIPTS = 200;

type OrchestrationDeltaReducer = (state: StaveState, delta: SyncDelta) => Partial<StaveState>;

function upsertSubagentActivity(
  list: readonly SubagentActivityItem[],
  item: SubagentActivityItem
): readonly SubagentActivityItem[] {
  if (list.some((row) => row.id === item.id))
    return list.map((row) => {
      if (row.id === item.id) return item;
      return row;
    });
  const tasks = [...list, item];
  return tasks.toSorted((a, b) => (a.startedAtUnixMs ?? 0) - (b.startedAtUnixMs ?? 0));
}

export function prependAuditReceipt(
  existing: readonly AuditReceiptItem[],
  receipt: AuditReceiptItem
): readonly AuditReceiptItem[] {
  const deduped = existing.filter((item) => item.receiptId !== receipt.receiptId);
  return [receipt, ...deduped].slice(0, MAX_AUDIT_RECEIPTS);
}

function applyQueueUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const res = fromBinary(SessionQueueListResponseSchema, delta.payload);
  const sessionId = res.sessionId || delta.sessionId;
  if (!sessionId) return {};
  return {
    queuedBySession: {
      ...state.queuedBySession,
      [sessionId]: res.items.map(mapQueuedMessage),
    },
  };
}

function applySubagentUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const activity = mapSubagentActivity(fromBinary(SubagentActivitySchema, delta.payload));
  const parentId = activity.parentSessionId || delta.sessionId;
  if (!parentId) return {};
  const existing = state.subagentsBySession[parentId] ?? [];
  return {
    subagentsBySession: {
      ...state.subagentsBySession,
      [parentId]: upsertSubagentActivity(existing, activity),
    },
  };
}

function applyPlanUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const plan = mapPlanGoal(fromBinary(PlanGoalStateSchema, delta.payload));
  const sessionId = plan.sessionId || delta.sessionId;
  if (!sessionId) return {};
  return {
    planGoalBySession: {
      ...state.planGoalBySession,
      [sessionId]: plan,
    },
  };
}

function applyDagUpdated(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const snap = mapDagSnapshot(fromBinary(DagSnapshotSchema, delta.payload));
  if (!snap.projectId) return {};
  return {
    dagByProjectId: {
      ...state.dagByProjectId,
      [snap.projectId]: snap,
    },
  };
}

function applyAuditRecorded(state: StaveState, delta: SyncDelta): Partial<StaveState> {
  const receipt = mapAuditReceipt(fromBinary(AuditReceiptSchema, delta.payload));
  return {
    auditReceipts: prependAuditReceipt(state.auditReceipts, receipt),
  };
}

export function policyUpdate(state: StaveState, guardianPolicy: GuardianPolicyState) {
  if ((state.guardianPolicy.revision ?? 0) > (guardianPolicy.revision ?? 0)) return {};
  return { guardianPolicy };
}
export const ORCHESTRATION_DELTA_REDUCERS: Readonly<Record<number, OrchestrationDeltaReducer>> = {
  [SyncDeltaOp.GUARDIAN_UPDATED]: (state, delta) =>
    policyUpdate(state, mapGuardianPolicy(fromBinary(GuardianPolicySchema, delta.payload))),
  [SyncDeltaOp.QUEUE_UPDATED]: applyQueueUpdated,
  [SyncDeltaOp.SUBAGENT_UPDATED]: applySubagentUpdated,
  [SyncDeltaOp.PLAN_UPDATED]: applyPlanUpdated,
  [SyncDeltaOp.DAG_UPDATED]: applyDagUpdated,
  [SyncDeltaOp.AUDIT_RECORDED]: applyAuditRecorded,
};
