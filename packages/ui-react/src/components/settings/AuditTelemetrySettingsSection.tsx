import type { GuardianPolicyState, SessionContextUsage, SessionSummary } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { CliBrandIcon } from "../CliBrandIcon";
import { Switch } from "../ui/primitives";
import { AuditReceiptsCard, TrustLedgerCard } from "./AuditTelemetryCards";

type GuardianPolicyField = keyof GuardianPolicyState;

interface ProviderRate {
  readonly inputPerMillion: number;
  readonly cachedPerMillion: number;
  readonly outputPerMillion: number;
}

interface MutableProviderMetrics {
  sessionCount: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

interface ProviderTelemetryRow {
  readonly toolId: string;
  readonly sessionCount: number;
  readonly totalTokens: number;
  readonly estimatedCostUsd: number;
}

const GUARDIAN_TOGGLES: ReadonlyArray<{
  readonly field: GuardianPolicyField;
  readonly labelKey: MessageKey;
}> = [
  { field: "enabled", labelKey: "audit.guardianEnabled" },
  { field: "allowLowRiskWorkspaceReads", labelKey: "audit.guardianReads" },
  { field: "allowLowRiskWorkspaceWrites", labelKey: "audit.guardianWrites" },
];

const DEFAULT_PROVIDER_RATE: ProviderRate = {
  inputPerMillion: 2,
  cachedPerMillion: 0.5,
  outputPerMillion: 8,
};

const PROVIDER_RATES: Readonly<Record<string, ProviderRate>> = {
  claude: { inputPerMillion: 3, cachedPerMillion: 0.3, outputPerMillion: 15 },
  codex: { inputPerMillion: 2.5, cachedPerMillion: 0.625, outputPerMillion: 10 },
  gemini: { inputPerMillion: 1.25, cachedPerMillion: 0.3125, outputPerMillion: 10 },
  agy: { inputPerMillion: 1.25, cachedPerMillion: 0.3125, outputPerMillion: 10 },
  qwen: { inputPerMillion: 0.8, cachedPerMillion: 0.2, outputPerMillion: 2.4 },
  grok: { inputPerMillion: 3, cachedPerMillion: 0.75, outputPerMillion: 15 },
};

function resolveUsageTokens(usage: SessionContextUsage): number {
  const breakdown =
    Math.max(0, usage.inputTokens) +
    Math.max(0, usage.cacheWriteTokens ?? 0) +
    Math.max(0, usage.outputTokens);
  if (breakdown > usage.usedTokens) return breakdown;
  return Math.max(0, usage.usedTokens);
}

function estimateUsageCostUsd(toolId: string, usage: SessionContextUsage): number {
  if (typeof usage.costUsd === "number" && Number.isFinite(usage.costUsd) && usage.costUsd > 0) {
    return usage.costUsd;
  }
  const rate = PROVIDER_RATES[toolId.toLowerCase()] ?? DEFAULT_PROVIDER_RATE;
  const cachedTokens = Math.max(0, usage.cachedTokens);
  const outputTokens = Math.max(0, usage.outputTokens);
  const uncachedFromInput = Math.max(0, usage.inputTokens - cachedTokens);
  const uncachedFromUsed = Math.max(0, usage.usedTokens - outputTokens - cachedTokens);
  const effectiveInput = Math.max(uncachedFromInput, uncachedFromUsed);
  const inputCost = (effectiveInput * rate.inputPerMillion) / 1_000_000;
  const cachedCost = (cachedTokens * rate.cachedPerMillion) / 1_000_000;
  const outputCost = (outputTokens * rate.outputPerMillion) / 1_000_000;
  return inputCost + cachedCost + outputCost;
}

function addProviderUsage(
  buckets: Map<string, MutableProviderMetrics>,
  toolId: string,
  usage: SessionContextUsage | undefined
): void {
  const key = toolId.trim();
  if (!key) return;
  const entry = buckets.get(key) ?? { sessionCount: 0, totalTokens: 0, estimatedCostUsd: 0 };
  entry.sessionCount += 1;
  if (usage) {
    entry.totalTokens += resolveUsageTokens(usage);
    entry.estimatedCostUsd += estimateUsageCostUsd(key, usage);
  }
  buckets.set(key, entry);
}

function compareTelemetryRows(a: ProviderTelemetryRow, b: ProviderTelemetryRow): number {
  if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens;
  if (b.sessionCount !== a.sessionCount) return b.sessionCount - a.sessionCount;
  return a.toolId.localeCompare(b.toolId);
}

function aggregateProviderTelemetry(
  sessions: readonly SessionSummary[],
  usageBySession: Readonly<Record<string, SessionContextUsage>>
): readonly ProviderTelemetryRow[] {
  const buckets = new Map<string, MutableProviderMetrics>();
  const seenIds = new Set<string>();

  for (const session of sessions) {
    seenIds.add(session.id);
    const usage = usageBySession[session.id];
    addProviderUsage(buckets, session.cli || usage?.cli || "", usage);
  }

  for (const [sessionId, usage] of Object.entries(usageBySession)) {
    if (seenIds.has(sessionId)) continue;
    addProviderUsage(buckets, usage.cli, usage);
  }

  return Array.from(buckets.entries())
    .map(([toolId, metrics]) => ({
      toolId,
      sessionCount: metrics.sessionCount,
      totalTokens: metrics.totalTokens,
      estimatedCostUsd: metrics.estimatedCostUsd,
    }))
    .toSorted(compareTelemetryRows);
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}k`;
  return String(Math.round(tokens));
}

function formatUsdCost(usd: number): string {
  if (usd <= 0) return "$0.00";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function GuardianPolicyCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const policy = useSlice((s) => s.guardianPolicy);

  const toggleField = (field: GuardianPolicyField, checked: boolean) => {
    const next: GuardianPolicyState = {
      enabled: policy.enabled,
      allowLowRiskWorkspaceReads: policy.allowLowRiskWorkspaceReads,
      allowLowRiskWorkspaceWrites: policy.allowLowRiskWorkspaceWrites,
      [field]: checked,
    };
    void dispatch({
      kind: "governance.setGuardianPolicy",
      enabled: next.enabled,
      allowLowRiskWorkspaceReads: next.allowLowRiskWorkspaceReads,
      allowLowRiskWorkspaceWrites: next.allowLowRiskWorkspaceWrites,
    });
  };

  return (
    <section data-testid="solir-audit-guardian-policy" className="space-y-2">
      <h3 className="px-1 text-[13px] font-medium text-foreground">{t("audit.guardianTitle")}</h3>
      <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {GUARDIAN_TOGGLES.map((item) => (
          <div
            key={item.field}
            className="flex items-center justify-between gap-4 px-4 py-3 text-[13px]"
          >
            <span className="text-foreground">{t(item.labelKey)}</span>
            <Switch
              aria-label={t(item.labelKey)}
              checked={policy[item.field]}
              onCheckedChange={(checked) => toggleField(item.field, checked)}
            />
          </div>
        ))}
      </div>
      <p className="px-1 text-xs text-muted-foreground">{t("audit.redlineGuarantee")}</p>
    </section>
  );
}

function TelemetrySummaryCard() {
  const { t } = useI18n();
  const sessions = useSlice((s) => s.sessions);
  const usageBySession = useSlice((s) => s.usageBySession);
  const rows = aggregateProviderTelemetry(sessions, usageBySession);

  return (
    <section data-testid="solir-audit-telemetry" className="space-y-2">
      <h3 className="px-1 text-[13px] font-medium text-foreground">{t("audit.telemetryTitle")}</h3>
      <div className="overflow-hidden rounded-2xl border border-border/75 bg-card/85">
        {rows.length === 0 && (
          <p className="px-4 py-5 text-center text-xs text-muted-foreground">
            {t("audit.telemetryEmpty")}
          </p>
        )}
        {rows.length > 0 && (
          <div>
            <div className="grid grid-cols-[minmax(0,1fr)_56px_72px_72px] items-center gap-3 border-b border-border/50 px-4 py-2 text-[11px] font-medium text-muted-foreground">
              <span aria-hidden="true" />
              <span className="text-right">{t("audit.telemetrySessions")}</span>
              <span className="text-right">{t("audit.telemetryTokens")}</span>
              <span className="text-right">{t("audit.telemetryCost")}</span>
            </div>
            <div className="divide-y divide-border/50">
              {rows.map((row) => (
                <div
                  key={row.toolId}
                  data-testid={`solir-telemetry-provider-${row.toolId}`}
                  className="grid grid-cols-[minmax(0,1fr)_56px_72px_72px] items-center gap-3 px-4 py-3 text-[13px]"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <CliBrandIcon cliId={row.toolId} className="size-3.5 shrink-0" />
                    <span className="truncate font-mono text-xs font-medium text-foreground">
                      {row.toolId}
                    </span>
                  </div>
                  <span className="text-right font-mono text-xs tabular-nums text-foreground">
                    {row.sessionCount}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-foreground">
                    {formatCompactTokens(row.totalTokens)}
                  </span>
                  <span className="text-right font-mono text-xs tabular-nums text-foreground">
                    {formatUsdCost(row.estimatedCostUsd)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

export function AuditTelemetrySettingsSection() {
  const { t } = useI18n();

  return (
    <div data-testid="solir-audit-settings-section" className="space-y-6">
      <div className="space-y-1">
        <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {t("audit.title")}
        </h2>
        <p className="text-[13px] text-muted-foreground">{t("audit.subtitle")}</p>
      </div>
      <GuardianPolicyCard />
      <TrustLedgerCard />
      <AuditReceiptsCard />
      <TelemetrySummaryCard />
    </div>
  );
}
