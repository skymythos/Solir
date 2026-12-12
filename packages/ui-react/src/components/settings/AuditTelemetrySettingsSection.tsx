import { Activity, Lock, ShieldCheck } from "lucide-react";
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
  const breakdown = Math.max(0, usage.inputTokens) + Math.max(0, usage.outputTokens);
  if (breakdown > usage.usedTokens) return breakdown;
  return Math.max(0, usage.usedTokens);
}

function estimateUsageCostUsd(toolId: string, usage: SessionContextUsage): number {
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
    <div
      data-testid="solir-audit-guardian-policy"
      className="space-y-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <ShieldCheck className="size-4 text-primary" />
        <h3 className="text-xs font-semibold text-foreground">{t("audit.guardianTitle")}</h3>
      </div>

      <div className="space-y-2">
        {GUARDIAN_TOGGLES.map((item) => (
          <div
            key={item.field}
            className="flex items-center justify-between gap-3 rounded-lg border border-border/70 bg-secondary/25 px-3 py-2 text-xs"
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

      <div className="flex items-start gap-2 rounded-lg border border-border bg-secondary/45 p-2.5 text-xs text-muted-foreground">
        <Lock className="mt-0.5 size-3.5 shrink-0 text-[var(--ok)]" />
        <span>{t("audit.redlineGuarantee")}</span>
      </div>
    </div>
  );
}

function TelemetrySummaryCard() {
  const { t } = useI18n();
  const sessions = useSlice((s) => s.sessions);
  const usageBySession = useSlice((s) => s.usageBySession);
  const rows = aggregateProviderTelemetry(sessions, usageBySession);

  return (
    <div
      data-testid="solir-audit-telemetry"
      className="space-y-3 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-center gap-2">
        <Activity className="size-4 text-primary" />
        <h3 className="text-xs font-semibold text-foreground">{t("audit.telemetryTitle")}</h3>
      </div>

      {rows.length === 0 && (
        <p className="rounded-lg border border-dashed border-border bg-secondary/20 px-3 py-2.5 text-xs text-muted-foreground">
          {t("audit.telemetryEmpty")}
        </p>
      )}

      {rows.length > 0 && (
        <div className="space-y-2">
          {rows.map((row) => (
            <div
              key={row.toolId}
              data-testid={`solir-telemetry-provider-${row.toolId}`}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-4 rounded-lg border border-border/80 bg-secondary/25 px-3 py-2 text-xs"
            >
              <div className="flex min-w-0 items-center gap-2">
                <CliBrandIcon cliId={row.toolId} className="size-3.5 shrink-0" />
                <span className="truncate font-mono font-medium text-foreground">{row.toolId}</span>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-muted-foreground">
                  {t("audit.telemetrySessions")}
                </div>
                <div className="font-mono tabular-nums text-foreground">{row.sessionCount}</div>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-muted-foreground">
                  {t("audit.telemetryTokens")}
                </div>
                <div className="font-mono tabular-nums text-foreground">
                  {formatCompactTokens(row.totalTokens)}
                </div>
              </div>
              <div className="text-right">
                <div className="text-[10px] text-muted-foreground">{t("audit.telemetryCost")}</div>
                <div className="font-mono tabular-nums text-foreground">
                  {formatUsdCost(row.estimatedCostUsd)}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AuditTelemetrySettingsSection() {
  const { t } = useI18n();

  return (
    <div data-testid="solir-audit-settings-section" className="space-y-4">
      <div className="space-y-0.5">
        <h2 className="font-sans text-base font-semibold text-foreground">{t("audit.title")}</h2>
        <p className="text-xs text-muted-foreground">{t("audit.subtitle")}</p>
      </div>
      <GuardianPolicyCard />
      <TrustLedgerCard />
      <AuditReceiptsCard />
      <TelemetrySummaryCard />
    </div>
  );
}
