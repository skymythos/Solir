import type { StaveState } from "../state/types";
import { updateSessionView } from "../state/sessionView";
import { agentWorkspace, conversationPermission, sameWorkspace } from "../types/agentPermission";
import { projectExecutionMode } from "../types/projectExecution";
import { localProjectMain } from "../types/threadPanel";
import { upsertById } from "../types/entries";
import {
  AuditReceiptSchema,
  AuditReceiptsListRequestSchema,
  AuditReceiptsListResponseSchema,
  BootstrapRequestSchema,
  ClefOp,
  GuardianOverrideRequestSchema,
  GuardianPolicySchema,
  TrustLedgerEntrySchema,
  TrustLedgerListResponseSchema,
  TrustLedgerSetRequestSchema,
} from "@solir/protocol";
import {
  mapAuditReceipt,
  mapGuardianPolicy,
  mapTrustLedgerEntry,
  toPbTrustEntryKind,
} from "../clef/orchestrationMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { policyUpdate, prependAuditReceipt } from "../clef/syncOrchestrationReducers";
import { runWithErrorToast, type ControllerContext } from "./types";

const MAX_AUDIT_RECEIPTS = 200;

type OrchestrationGovernanceHandlers = Pick<
  ParsedIntentRegistry,
  | "governance.refreshTrustLedger"
  | "governance.setTrustEntry"
  | "governance.refreshAudit"
  | "governance.setAgentPermission"
  | "governance.setGuardianPolicy"
  | "governance.overrideReceipt"
>;

async function handleRefreshTrustLedger(ctx: ControllerContext): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load trust ledger", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.TRUST_LEDGER_LIST,
      reqSchema: BootstrapRequestSchema,
      reqInit: {},
      resSchema: TrustLedgerListResponseSchema,
    });
    ctx.store.setState({ trustLedger: res.entries.map(mapTrustLedgerEntry) });
  });
}

async function handleSetTrustEntry(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"governance.setTrustEntry">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to update trust entry", async () => {
    const pb = await ctx.clef.call({
      op: ClefOp.TRUST_LEDGER_SET,
      reqSchema: TrustLedgerSetRequestSchema,
      reqInit: {
        id: intent.id,
        kind: toPbTrustEntryKind(intent.entryKind),
        subjectPath: intent.subjectPath,
        contentSha256: intent.contentSha256,
        trusted: intent.trusted,
        capabilities: [...(intent.capabilities ?? [])],
      },
      resSchema: TrustLedgerEntrySchema,
    });
    const mapped = mapTrustLedgerEntry(pb);
    ctx.store.setState((s) => ({ trustLedger: upsertById(s.trustLedger, mapped) }));
    if (intent.trusted) {
      ctx.showToast("Trust entry approved");
      return;
    }
    ctx.showToast("Trust entry revoked");
  });
}

async function handleRefreshAudit(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"governance.refreshAudit">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load audit receipts", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.AUDIT_RECEIPTS_LIST,
      reqSchema: AuditReceiptsListRequestSchema,
      reqInit: {
        limit: intent.limit,
        sessionId: intent.sessionId ?? "",
      },
      resSchema: AuditReceiptsListResponseSchema,
    });
    ctx.store.setState((state) => ({
      auditReceipts: res.receipts.map(mapAuditReceipt).slice(0, MAX_AUDIT_RECEIPTS),
      ...policyUpdate(state, mapGuardianPolicy(res.guardianPolicy)),
    }));
  });
}

async function handleSetGuardianPolicy(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"governance.setGuardianPolicy">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to update guardian policy", async () => {
    const pb = await ctx.clef.call({
      op: ClefOp.GUARDIAN_SET_POLICY,
      reqSchema: GuardianPolicySchema,
      reqInit: {
        enabled: intent.enabled,
        allowLowRiskWorkspaceReads: intent.allowLowRiskWorkspaceReads,
        allowLowRiskWorkspaceWrites: intent.allowLowRiskWorkspaceWrites,
      },
      resSchema: GuardianPolicySchema,
    });
    const guardianPolicy = mapGuardianPolicy(pb);
    ctx.store.setState((state) => policyUpdate(state, guardianPolicy));
    if (guardianPolicy.enabled) {
      ctx.showToast("Guardian auto-review enabled");
      return;
    }
    ctx.showToast("Guardian auto-review disabled");
  });
}

async function handleOverrideReceipt(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"governance.overrideReceipt">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to record human override", async () => {
    const pb = await ctx.clef.call({
      op: ClefOp.GUARDIAN_OVERRIDE,
      reqSchema: GuardianOverrideRequestSchema,
      reqInit: {
        receiptId: intent.receiptId,
        comment: intent.comment ?? "",
      },
      resSchema: AuditReceiptSchema,
    });
    const receipt = mapAuditReceipt(pb);
    ctx.store.setState((s) => ({
      auditReceipts: prependAuditReceipt(s.auditReceipts, receipt),
    }));
    ctx.showToast("Human override recorded");
  });
}

function sameReadOnlyView(start: StaveState, current: StaveState) {
  return Boolean(
    current.activeProjectId &&
    sameWorkspace(start, current) &&
    current.sessionViewKey === start.sessionViewKey &&
    current.activeSessionId === start.activeSessionId &&
    current.activeProjectId === start.activeProjectId &&
    current.selectedCli === start.selectedCli &&
    current.composerMode === start.composerMode &&
    (current.composerMode === "read" || current.composerMode === "discuss")
  );
}

function executionMode(state: StaveState) {
  if (agentWorkspace(state)) return "workspace";
  if (localProjectMain(state)) return projectExecutionMode(state) ?? "propose";
  return "write";
}

export function createOrchestrationGovernanceHandlers(
  ctx: ControllerContext
): OrchestrationGovernanceHandlers {
  return {
    "governance.refreshTrustLedger": () => handleRefreshTrustLedger(ctx),
    "governance.setTrustEntry": (intent) => handleSetTrustEntry(ctx, intent),
    "governance.refreshAudit": (intent) => handleRefreshAudit(ctx, intent),
    "governance.setAgentPermission": (intent) =>
      runWithErrorToast(ctx, "Could not save agent permissions", async () => {
        const { toolId, sessionId, mode, revision, confirmFull } = intent;
        const start = ctx.store.getState();
        if (sessionId !== start.activeSessionId || start.selectedCli !== toolId) return;
        if (start.composerSending || start.composerReview) return;
        updateSessionView(ctx.store, start.sessionViewKey, () => ({ composerSending: true }));
        try {
          const policy = await ctx.clef.call({
            op: ClefOp.GUARDIAN_SET_POLICY,
            reqSchema: GuardianPolicySchema,
            reqInit: { change: { toolId, sessionId, mode, revision, confirmFull } },
            resSchema: GuardianPolicySchema,
          });
          const result = mapGuardianPolicy(policy);
          ctx.store.setState((state) => {
            const change = policyUpdate(state, result);
            if (!change.guardianPolicy || mode === "inherit" || !sameReadOnlyView(start, state))
              return change;
            const saved = conversationPermission(result, toolId, sessionId);
            if (saved !== mode) return change;
            const composerMode = executionMode(state);
            if (!state.composerSending || state.composerReview) return change;
            return { ...change, composerMode };
          });
        } finally {
          updateSessionView(ctx.store, start.sessionViewKey, () => ({ composerSending: false }));
        }
      }),
    "governance.setGuardianPolicy": (intent) => handleSetGuardianPolicy(ctx, intent),
    "governance.overrideReceipt": (intent) => handleOverrideReceipt(ctx, intent),
  };
}
