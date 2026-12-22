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
  type TrustLedgerItem,
} from "@solir/protocol";
import {
  mapAuditReceipt,
  mapGuardianPolicy,
  mapTrustLedgerEntry,
  toPbTrustEntryKind,
} from "../clef/orchestrationMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { policyUpdate, prependAuditReceipt } from "./syncOrchestrationReducers";
import { runWithErrorToast, type ControllerContext } from "./types";

const MAX_AUDIT_RECEIPTS = 200;

export type OrchestrationGovernanceHandlers = Pick<
  ParsedIntentRegistry,
  | "governance.refreshTrustLedger"
  | "governance.setTrustEntry"
  | "governance.refreshAudit"
  | "governance.setAgentPermission"
  | "governance.setGuardianPolicy"
  | "governance.overrideReceipt"
>;

function upsertTrustEntry(
  list: readonly TrustLedgerItem[],
  entry: TrustLedgerItem
): readonly TrustLedgerItem[] {
  const idx = list.findIndex((item) => item.id === entry.id);
  if (idx === -1) return [...list, entry];
  return list.map((item, i) => {
    if (i === idx) return entry;
    return item;
  });
}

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
    ctx.store.setState((s) => ({ trustLedger: upsertTrustEntry(s.trustLedger, mapped) }));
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
        const policy = await ctx.clef.call({
          op: ClefOp.GUARDIAN_SET_POLICY,
          reqSchema: GuardianPolicySchema,
          reqInit: { change: { toolId, sessionId, mode, revision, confirmFull } },
          resSchema: GuardianPolicySchema,
        });
        ctx.store.setState((state) => policyUpdate(state, mapGuardianPolicy(policy)));
      }),
    "governance.setGuardianPolicy": (intent) => handleSetGuardianPolicy(ctx, intent),
    "governance.overrideReceipt": (intent) => handleOverrideReceipt(ctx, intent),
  };
}
