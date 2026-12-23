import type {
  CollaborationModeName,
  ConversationDetailMode,
  FollowUpQueueMode,
  QueueMutationKindName,
  TrustEntryKindName,
  TurnForkWorktreeMode,
} from "@solir/protocol";
import {
  failExternalField as fail,
  optBool,
  optOneOf,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { OrchestrationAppIntent } from "./orchestrationTypes";

const QUEUE_MUTATIONS: readonly QueueMutationKindName[] = [
  "enqueue",
  "update",
  "reorder",
  "remove",
  "clear",
];

const FORK_WORKTREE_MODES: readonly TurnForkWorktreeMode[] = [
  "current",
  "same_worktree",
  "new_worktree",
];

const TRUST_ENTRY_KINDS: readonly TrustEntryKindName[] = [
  "workspace_setup",
  "lifecycle_hook",
  "plugin_manifest",
  "approval",
];

const COLLABORATION_MODES: readonly CollaborationModeName[] = ["default", "plan"];
const DETAIL_MODES: readonly ConversationDetailMode[] = ["STEPS_COMMANDS", "STEPS_PROSE"];
const FOLLOW_UP_MODES: readonly FollowUpQueueMode[] = ["steer", "queue"];

function parseAnswersRecord(raw: unknown): Readonly<Record<string, readonly string[]>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, readonly string[]> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      out[k] = v.filter((item): item is string => typeof item === "string");
    }
  }
  return out;
}

export type OrchestrationIntentKind = OrchestrationAppIntent["kind"];

function optStrArray(o: Obj, field: string, kind: string): readonly string[] | undefined {
  if (o[field] === undefined) return undefined;
  return reqStrArray(o, field, kind);
}

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function optNullableNum(o: Obj, field: string, kind: string): number | null | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

export const EXTERNAL_ORCHESTRATION_PARSERS: Readonly<
  Record<OrchestrationIntentKind, (o: Obj) => OrchestrationAppIntent>
> = {
  "session.steer": (o) => ({
    kind: "session.steer",
    queueItemId: optStr(o, "queueItemId", "session.steer"),
    expectedRunId: optStr(o, "expectedRunId", "session.steer"),
    fromComposer: optBool(o, "fromComposer", "session.steer"),
    sessionId: reqStr(o, "sessionId", "session.steer"),
    prompt: reqStr(o, "prompt", "session.steer"),
    idempotencyKey: optStr(o, "idempotencyKey", "session.steer"),
  }),
  "session.queueUpsert": (o) => ({
    kind: "session.queueUpsert",
    expectedRunId: optStr(o, "expectedRunId", "session.queueUpsert"),
    fromComposer: optBool(o, "fromComposer", "session.queueUpsert"),
    sessionId: reqStr(o, "sessionId", "session.queueUpsert"),
    mutation: reqOneOf(o, "mutation", QUEUE_MUTATIONS),
    itemId: optStr(o, "itemId", "session.queueUpsert"),
    prompt: optStr(o, "prompt", "session.queueUpsert"),
    model: optStr(o, "model", "session.queueUpsert"),
    effort: optStr(o, "effort", "session.queueUpsert"),
    orderedIds: optStrArray(o, "orderedIds", "session.queueUpsert"),
  }),
  "session.queueList": (o) => ({
    kind: "session.queueList",
    sessionId: reqStr(o, "sessionId", "session.queueList"),
  }),
  "session.setPinned": (o) => ({
    kind: "session.setPinned",
    sessionId: reqStr(o, "sessionId", "session.setPinned"),
    pinned: reqBool(o, "pinned", "session.setPinned"),
  }),
  "session.takeoverLocal": (o) => ({
    kind: "session.takeoverLocal",
    sessionId: reqStr(o, "sessionId", "session.takeoverLocal"),
  }),
  "session.forkAtTurn": (o) => ({
    kind: "session.forkAtTurn",
    sessionId: reqStr(o, "sessionId", "session.forkAtTurn"),
    upToSeq: optNum(o, "upToSeq", "session.forkAtTurn"),
    worktreeMode: optOneOf(o, "worktreeMode", FORK_WORKTREE_MODES),
  }),
  "session.search": (o) => ({
    kind: "session.search",
    query: reqStr(o, "query", "session.search"),
    limit: optNum(o, "limit", "session.search"),
  }),
  "orchestration.dagRefresh": (o) => ({
    kind: "orchestration.dagRefresh",
    projectId: reqStr(o, "projectId", "orchestration.dagRefresh"),
  }),
  "orchestration.dagDispatch": (o) => ({
    kind: "orchestration.dagDispatch",
    projectId: reqStr(o, "projectId", "orchestration.dagDispatch"),
    taskId: optStr(o, "taskId", "orchestration.dagDispatch"),
    title: reqStr(o, "title", "orchestration.dagDispatch"),
    prompt: reqStr(o, "prompt", "orchestration.dagDispatch"),
    toolId: optStr(o, "toolId", "orchestration.dagDispatch"),
    dependsOn: optStrArray(o, "dependsOn", "orchestration.dagDispatch"),
    gateId: optStr(o, "gateId", "orchestration.dagDispatch"),
    allowStaleBase: optBool(o, "allowStaleBase", "orchestration.dagDispatch"),
    useWorktree: optBool(o, "useWorktree", "orchestration.dagDispatch"),
  }),
  "orchestration.gateCreate": (o) => ({
    kind: "orchestration.gateCreate",
    projectId: reqStr(o, "projectId", "orchestration.gateCreate"),
    gateId: optStr(o, "gateId", "orchestration.gateCreate"),
    title: reqStr(o, "title", "orchestration.gateCreate"),
    prompt: optStr(o, "prompt", "orchestration.gateCreate"),
  }),
  "orchestration.gateResolve": (o) => ({
    kind: "orchestration.gateResolve",
    projectId: reqStr(o, "projectId", "orchestration.gateResolve"),
    gateId: reqStr(o, "gateId", "orchestration.gateResolve"),
    approved: reqBool(o, "approved", "orchestration.gateResolve"),
    comment: optStr(o, "comment", "orchestration.gateResolve"),
  }),
  "governance.refreshTrustLedger": () => ({ kind: "governance.refreshTrustLedger" }),
  "governance.setTrustEntry": (o) => ({
    kind: "governance.setTrustEntry",
    id: reqStr(o, "id", "governance.setTrustEntry"),
    entryKind: reqOneOf(o, "entryKind", TRUST_ENTRY_KINDS),
    subjectPath: reqStr(o, "subjectPath", "governance.setTrustEntry"),
    contentSha256: reqStr(o, "contentSha256", "governance.setTrustEntry"),
    trusted: reqBool(o, "trusted", "governance.setTrustEntry"),
    capabilities: optStrArray(o, "capabilities", "governance.setTrustEntry"),
  }),
  "governance.refreshAudit": (o) => ({
    kind: "governance.refreshAudit",
    limit: optNum(o, "limit", "governance.refreshAudit"),
    sessionId: optStr(o, "sessionId", "governance.refreshAudit"),
  }),
  "governance.setAgentPermission": (o) => ({
    kind: "governance.setAgentPermission",
    toolId: reqOneOf(o, "toolId", ["codex", "agy", "claude"] as const),
    sessionId: optStr(o, "sessionId", "governance.setAgentPermission"),
    mode: reqOneOf(o, "mode", ["auto", "ask", "full", "inherit"] as const),
    confirmFull: reqBool(o, "confirmFull", "governance.setAgentPermission"),
    revision:
      optNum(o, "revision", "governance.setAgentPermission") ??
      fail("governance.setAgentPermission", "revision"),
  }),
  "governance.setGuardianPolicy": (o) => ({
    kind: "governance.setGuardianPolicy",
    enabled: reqBool(o, "enabled", "governance.setGuardianPolicy"),
    allowLowRiskWorkspaceReads: reqBool(
      o,
      "allowLowRiskWorkspaceReads",
      "governance.setGuardianPolicy"
    ),
    allowLowRiskWorkspaceWrites: reqBool(
      o,
      "allowLowRiskWorkspaceWrites",
      "governance.setGuardianPolicy"
    ),
  }),
  "governance.overrideReceipt": (o) => ({
    kind: "governance.overrideReceipt",
    receiptId: reqStr(o, "receiptId", "governance.overrideReceipt"),
    comment: optStr(o, "comment", "governance.overrideReceipt"),
  }),
  "review.addDiffNote": (o) => ({
    kind: "review.addDiffNote",
    projectId: reqStr(o, "projectId", "review.addDiffNote"),
    filePath: reqStr(o, "filePath", "review.addDiffNote"),
    lineNumber: optNullableNum(o, "lineNumber", "review.addDiffNote"),
    lineStart: optNum(o, "lineStart", "review.addDiffNote"),
    noteId: optStr(o, "noteId", "review.addDiffNote"),
    side: optOneOf(o, "side", ["old", "new"] as const),
    lineText: reqStr(o, "lineText", "review.addDiffNote"),
    comment: reqStr(o, "comment", "review.addDiffNote"),
  }),
  "review.removeDiffNote": (o) => ({
    kind: "review.removeDiffNote",
    projectId: reqStr(o, "projectId", "review.removeDiffNote"),
    noteId: reqStr(o, "noteId", "review.removeDiffNote"),
  }),
  "review.clearDiffNotes": (o) => ({
    kind: "review.clearDiffNotes",
    projectId: reqStr(o, "projectId", "review.clearDiffNotes"),
  }),
  "review.deliverNotes": (o) => ({
    kind: "review.deliverNotes",
    projectId: reqStr(o, "projectId", "review.deliverNotes"),
    sessionId: reqStr(o, "sessionId", "review.deliverNotes"),
    summaryPrompt: optStr(o, "summaryPrompt", "review.deliverNotes"),
  }),
  "worktree.dismissRecoveryNotice": () => ({ kind: "worktree.dismissRecoveryNotice" }),
  "attention.ackSession": (o) => ({
    kind: "attention.ackSession",
    sessionId: reqStr(o, "sessionId", "attention.ackSession"),
  }),
  "portal.respondUserInput": (o) => ({
    kind: "portal.respondUserInput",
    sessionId: reqStr(o, "sessionId", "portal.respondUserInput"),
    requestId: reqStr(o, "requestId", "portal.respondUserInput"),
    dismissed: reqBool(o, "dismissed", "portal.respondUserInput"),
    answers: parseAnswersRecord(o.answers),
  }),
  "portal.dismissPlanCta": (o) => ({
    kind: "portal.dismissPlanCta",
    blockId: reqStr(o, "blockId", "portal.dismissPlanCta"),
  }),
  "composer.setCollaborationMode": (o) => ({
    kind: "composer.setCollaborationMode",
    mode: reqOneOf(o, "mode", COLLABORATION_MODES),
  }),
  "session.compact": (o) => ({
    kind: "session.compact",
    sessionId: reqStr(o, "sessionId", "session.compact"),
  }),
  "ui.setConversationDetailMode": (o) => ({
    kind: "ui.setConversationDetailMode",
    mode: reqOneOf(o, "mode", DETAIL_MODES),
  }),
  "ui.setFollowUpQueueMode": (o) => ({
    kind: "ui.setFollowUpQueueMode",
    mode: reqOneOf(o, "mode", FOLLOW_UP_MODES),
  }),
};
