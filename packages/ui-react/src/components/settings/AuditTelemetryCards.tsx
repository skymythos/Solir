import { FileCheck2, Fingerprint } from "lucide-react";
import type {
  AuditReceiptItem,
  AuditRiskLevelName,
  GuardianDecisionName,
  TrustEntryStatusName,
  TrustLedgerItem,
} from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const OVERRIDE_PREFIX = "human_override_for=";

const TRUST_STATUS_VARIANT: Readonly<Record<TrustEntryStatusName, BadgeVariant>> = {
  trusted: "ok",
  untrusted: "secondary",
  modified: "warn",
  revoked: "destructive",
};

const RISK_BADGE_VARIANT: Readonly<Record<AuditRiskLevelName, BadgeVariant>> = {
  high: "warn",
  critical: "destructive",
};

const DECISION_BADGE_VARIANT: Readonly<Record<GuardianDecisionName, BadgeVariant>> = {
  low_risk_allow: "ok",
  escalate_human: "warn",
  deny: "destructive",
};

function parseOverrideTargetId(receipt: AuditReceiptItem): string {
  if (receipt.reviewer !== "human_override") return "";
  if (!receipt.rationale.startsWith(OVERRIDE_PREFIX)) return "";
  const rest = receipt.rationale.slice(OVERRIDE_PREFIX.length);
  const colonIdx = rest.indexOf(":");
  if (colonIdx >= 0) return rest.slice(0, colonIdx).trim();
  return rest.trim();
}

function collectOverriddenIds(receipts: readonly AuditReceiptItem[]): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const item of receipts) {
    const targetId = parseOverrideTargetId(item);
    if (targetId) ids.add(targetId);
  }
  return ids;
}

function canOverrideReceipt(
  receipt: AuditReceiptItem,
  overriddenIds: ReadonlySet<string>
): boolean {
  if (receipt.decision !== "escalate_human") return false;
  if (receipt.reviewer === "human_override") return false;
  if (receipt.actionKind === "human_override") return false;
  return !overriddenIds.has(receipt.receiptId);
}

function TrustLedgerRow({ entry }: { readonly entry: TrustLedgerItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const shortSha = entry.contentSha256.slice(0, 12);

  const updateTrust = (trusted: boolean) => {
    void dispatch({
      kind: "governance.setTrustEntry",
      id: entry.id,
      entryKind: entry.kind,
      subjectPath: entry.subjectPath,
      contentSha256: entry.contentSha256,
      trusted,
      capabilities: entry.capabilities,
    });
  };

  return (
    <div
      data-testid={`solir-trust-entry-${entry.id}`}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/25 px-3 py-2 text-xs"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-mono font-medium text-foreground">{entry.id}</span>
          <Badge variant="outline">{entry.kind}</Badge>
          <Badge variant={TRUST_STATUS_VARIANT[entry.status]}>{entry.status}</Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <span title={entry.contentSha256}>{shortSha}</span>
          {entry.subjectPath && (
            <span className="truncate" title={entry.subjectPath}>
              {entry.subjectPath}
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={entry.status === "trusted"}
          onClick={() => updateTrust(true)}
          className="h-7 px-2.5 text-[11px]"
        >
          {t("audit.trustApprove")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={entry.status === "revoked"}
          onClick={() => updateTrust(false)}
          className="h-7 px-2.5 text-[11px] text-destructive hover:text-destructive"
        >
          {t("audit.trustRevoke")}
        </Button>
      </div>
    </div>
  );
}

export function TrustLedgerCard() {
  const { t } = useI18n();
  const entries = useSlice((s) => s.trustLedger);

  return (
    <div
      data-testid="solir-audit-trust-ledger"
      className="space-y-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Fingerprint className="size-4 text-primary" />
          <h3 className="text-xs font-semibold text-foreground">{t("audit.trustLedgerTitle")}</h3>
        </div>
        {entries.length > 0 && <Badge variant="outline">{entries.length}</Badge>}
      </div>

      {entries.length === 0 && (
        <p className="rounded-lg border border-dashed border-border bg-secondary/20 px-3 py-2.5 text-xs text-muted-foreground">
          {t("audit.trustLedgerEmpty")}
        </p>
      )}

      {entries.length > 0 && (
        <div className="space-y-2">
          {entries.map((entry) => (
            <TrustLedgerRow key={entry.id} entry={entry} />
          ))}
        </div>
      )}
    </div>
  );
}

function AuditReceiptRow({
  receipt,
  allowOverride,
}: {
  readonly receipt: AuditReceiptItem;
  readonly allowOverride: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const isStamped = receipt.serverStampHex.trim().length > 0;

  return (
    <div
      data-testid={`solir-audit-receipt-${receipt.receiptId}`}
      className="flex flex-wrap items-start justify-between gap-2 rounded-lg border border-border/80 bg-secondary/25 px-3 py-2 text-xs"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-mono font-medium text-foreground">{receipt.actionKind}</span>
          <Badge variant={RISK_BADGE_VARIANT[receipt.riskLevel]}>{receipt.riskLevel}</Badge>
          <Badge variant={DECISION_BADGE_VARIANT[receipt.decision]}>{receipt.decision}</Badge>
          {isStamped && (
            <Badge variant="ok" title={receipt.serverStampHex.slice(0, 16)}>
              {t("audit.receiptStamped")}
            </Badge>
          )}
        </div>
        {receipt.targetResource && (
          <div
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={receipt.targetResource}
          >
            {receipt.targetResource}
          </div>
        )}
        {receipt.rationale && (
          <p className="m-0 break-words text-[11px] text-muted-foreground">{receipt.rationale}</p>
        )}
      </div>

      {allowOverride && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            void dispatch({
              kind: "governance.overrideReceipt",
              receiptId: receipt.receiptId,
            })
          }
          className="h-7 shrink-0 px-2.5 text-[11px]"
        >
          {t("audit.receiptOverride")}
        </Button>
      )}
    </div>
  );
}

export function AuditReceiptsCard() {
  const { t } = useI18n();
  const receipts = useSlice((s) => s.auditReceipts);
  const overriddenIds = collectOverriddenIds(receipts);

  return (
    <div
      data-testid="solir-audit-receipts"
      className="space-y-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileCheck2 className="size-4 text-primary" />
          <h3 className="text-xs font-semibold text-foreground">{t("audit.receiptsTitle")}</h3>
        </div>
        {receipts.length > 0 && <Badge variant="outline">{receipts.length}</Badge>}
      </div>

      {receipts.length === 0 && (
        <p className="rounded-lg border border-dashed border-border bg-secondary/20 px-3 py-2.5 text-xs text-muted-foreground">
          {t("audit.receiptsEmpty")}
        </p>
      )}

      {receipts.length > 0 && (
        <div className="space-y-2">
          {receipts.map((receipt) => (
            <AuditReceiptRow
              key={receipt.receiptId}
              receipt={receipt}
              allowOverride={canOverrideReceipt(receipt, overriddenIds)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
