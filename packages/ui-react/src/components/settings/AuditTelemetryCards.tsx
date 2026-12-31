import type { ReactNode } from "react";
import type {
  AuditReceiptItem,
  GuardianDecisionName,
  TrustEntryStatusName,
  TrustLedgerItem,
} from "@solir/protocol";
import { isPermissionRuntime } from "@solir/stave";
import { resolveCliDisplayName } from "../CliBrandIcon";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

const digestChars = 12;
const stampChars = 16;

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const OVERRIDE_PREFIX = "human_override_for=";
const ACTIONABLE_TRUST_VARIANT: Readonly<Partial<Record<TrustEntryStatusName, BadgeVariant>>> = {
  untrusted: "warn",
  modified: "warn",
  revoked: "destructive",
};
const ACTIONABLE_DECISION_VARIANT: Readonly<Partial<Record<GuardianDecisionName, BadgeVariant>>> = {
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

function StatusTag({
  label,
  variant,
}: {
  readonly label: string;
  readonly variant?: BadgeVariant;
}) {
  if (variant) return <Badge variant={variant}>{label}</Badge>;
  return <span className="text-xs font-medium text-[var(--ok)]">{label}</span>;
}

function GroupedListSection(props: {
  readonly testId: string;
  readonly title: string;
  readonly count: number;
  readonly emptyText: string;
  readonly children: ReactNode;
}) {
  return (
    <section data-testid={props.testId} className="space-y-2">
      <div className="flex items-center justify-between gap-2 px-1">
        <h3 className="text-[13px] font-medium text-foreground">{props.title}</h3>
        {props.count > 0 && (
          <span className="text-xs tabular-nums text-muted-foreground">{props.count}</span>
        )}
      </div>
      <div className="overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {props.count === 0 && (
          <p className="px-4 py-5 text-center text-xs text-muted-foreground">{props.emptyText}</p>
        )}
        {props.count > 0 && <div className="divide-y divide-border/50">{props.children}</div>}
      </div>
    </section>
  );
}

function rememberedScope(entry: TrustLedgerItem, title?: string) {
  const tool = entry.capabilities.find(isPermissionRuntime);
  if (tool) return [resolveCliDisplayName(tool), title].filter(Boolean).join(" · ");
  return "Solir";
}

function TrustLedgerRow({ entry }: { readonly entry: TrustLedgerItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const remembered = entry.kind === "approval";
  let label = entry.id;
  if (remembered) label = entry.subjectPath;
  const session = useSlice((s) => s.sessions.find((item) => entry.capabilities.includes(item.id)));
  let metaLine = [entry.kind, entry.subjectPath, entry.contentSha256.slice(0, digestChars)]
    .filter(Boolean)
    .join(" · ");

  if (remembered) metaLine = rememberedScope(entry, session?.title);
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
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span title={label} className="truncate font-medium text-foreground">
            {label}
          </span>
          <StatusTag label={entry.status} variant={ACTIONABLE_TRUST_VARIANT[entry.status]} />
        </div>
        <div className="truncate font-mono text-xs text-muted-foreground" title={metaLine}>
          {metaLine}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {!remembered && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={entry.status === "trusted"}
            onClick={() => updateTrust(true)}
            className="h-7 px-2.5 text-xs"
          >
            {t("audit.trustApprove")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={entry.status === "revoked"}
          onClick={() => updateTrust(false)}
          className="h-7 px-2.5 text-xs text-destructive hover:text-destructive"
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
    <GroupedListSection
      testId="solir-audit-trust-ledger"
      title={t("audit.trustLedgerTitle")}
      count={entries.length}
      emptyText={t("audit.trustLedgerEmpty")}
    >
      {entries.map((entry) => (
        <TrustLedgerRow key={entry.id} entry={entry} />
      ))}
    </GroupedListSection>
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
  const metaLine = [receipt.targetResource, receipt.riskLevel].filter(Boolean).join(" · ");

  return (
    <div
      data-testid={`solir-audit-receipt-${receipt.receiptId}`}
      className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-[13px]"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-medium text-foreground">{receipt.actionKind}</span>
          <StatusTag
            label={receipt.decision}
            variant={ACTIONABLE_DECISION_VARIANT[receipt.decision]}
          />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <span className="truncate font-mono" title={metaLine}>
            {metaLine}
          </span>
          {isStamped && (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true">·</span>
              <span
                className="text-[var(--ok)]"
                title={receipt.serverStampHex.slice(0, stampChars)}
              >
                {t("audit.receiptStamped")}
              </span>
            </span>
          )}
        </div>
        {receipt.rationale && (
          <p className="m-0 break-words text-xs text-muted-foreground/90">{receipt.rationale}</p>
        )}
      </div>

      {allowOverride && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            void dispatch({ kind: "governance.overrideReceipt", receiptId: receipt.receiptId })
          }
          className="h-7 shrink-0 px-2.5 text-xs"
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
    <GroupedListSection
      testId="solir-audit-receipts"
      title={t("audit.receiptsTitle")}
      count={receipts.length}
      emptyText={t("audit.receiptsEmpty")}
    >
      {receipts.map((receipt) => (
        <AuditReceiptRow
          key={receipt.receiptId}
          receipt={receipt}
          allowOverride={canOverrideReceipt(receipt, overriddenIds)}
        />
      ))}
    </GroupedListSection>
  );
}
