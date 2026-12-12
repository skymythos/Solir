import type { SessionContextUsage } from "@solir/protocol";
import { deriveSessionContextUsage } from "@solir/stave";
import { useI18n } from "../i18n";
import { useSlice } from "../primitives/StaveContext";
import { CliBrandIcon } from "./CliBrandIcon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    const val = tokens / 1_000_000;
    if (Math.abs(Math.round(val) - val) < 0.05) return `${Math.round(val)}M`;
    return `${val.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    const val = tokens / 1_000;
    if (val >= 100 || Math.abs(Math.round(val) - val) < 0.05) return `${Math.round(val)}k`;
    return `${val.toFixed(1)}k`;
  }
  return String(tokens);
}

function resolveRingColor(fraction: number): string {
  if (fraction >= 0.9) return "var(--destructive)";
  if (fraction >= 0.7) return "#d97706";
  return "var(--primary)";
}

function TokenMetricRow({ label, tokens }: { readonly label: string; readonly tokens: number }) {
  return (
    <div className="flex justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono text-foreground">{formatCompactTokens(tokens)}</span>
    </div>
  );
}

function ContextUsagePopoverBody({
  usage,
  fraction,
  strokeColor,
  usedLabel,
}: {
  readonly usage: SessionContextUsage;
  readonly fraction: number;
  readonly strokeColor: string;
  readonly usedLabel: string;
}) {
  const { t } = useI18n();
  const remaining = Math.max(0, Math.max(1, usage.contextWindow) - usage.usedTokens);
  const isReported = usage.source === "reported";

  return (
    <PopoverContent align="end" className="w-72 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <CliBrandIcon cliId={usage.cli} className="size-3.5 shrink-0" />
          <span>{t("composer.contextTitle")}</span>
        </div>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
          {isReported ? t("composer.contextReported") : t("composer.contextEstimated")}
        </span>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
          <span className="truncate text-muted-foreground">{usage.model}</span>
          <span className="shrink-0 font-semibold text-foreground">{usedLabel}</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full transition-all"
            style={{
              width: `${Math.max(2, Math.round(fraction * 100))}%`,
              backgroundColor: strokeColor,
            }}
          />
        </div>
      </div>

      <div className="space-y-1 border-t border-border pt-2 text-[11px]">
        <TokenMetricRow label={t("composer.contextInput")} tokens={usage.inputTokens} />
        {usage.cachedTokens > 0 ? (
          <TokenMetricRow label={t("composer.contextCached")} tokens={usage.cachedTokens} />
        ) : null}
        {usage.outputTokens > 0 ? (
          <TokenMetricRow label={t("composer.contextOutput")} tokens={usage.outputTokens} />
        ) : null}
        <TokenMetricRow label={t("composer.contextRemaining")} tokens={remaining} />
      </div>

      {!isReported ? (
        <p className="m-0 text-[10.5px] leading-snug text-muted-foreground">
          {t("composer.contextEstimatedNote")}
        </p>
      ) : null}
    </PopoverContent>
  );
}

export function ContextUsageBadge() {
  const { t } = useI18n();
  const usage = useSlice(deriveSessionContextUsage);
  const windowSize = Math.max(1, usage.contextWindow);
  const fraction = Math.min(1, Math.max(0, usage.usedTokens / windowSize));
  const percent = Math.round(fraction * 100);
  const radius = 5.5;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - Math.max(0.02, fraction));
  const strokeColor = resolveRingColor(fraction);
  const usedLabel = `${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(windowSize)} · ${percent}%`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-context-usage={usage.cli}
          aria-label={t("composer.contextAria")}
          title={usedLabel}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <svg viewBox="0 0 16 16" className="size-3.5 -rotate-90" aria-hidden="true">
            <circle
              cx="8"
              cy="8"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="2"
            />
            <circle
              cx="8"
              cy="8"
              r={radius}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <span>{`${percent}%`}</span>
        </button>
      </PopoverTrigger>
      <ContextUsagePopoverBody
        usage={usage}
        fraction={fraction}
        strokeColor={strokeColor}
        usedLabel={usedLabel}
      />
    </Popover>
  );
}
