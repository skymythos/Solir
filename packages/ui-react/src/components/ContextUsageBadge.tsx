import { magnitude } from "../lib/units";
import type { SessionContextUsage } from "@solir/protocol";
import { deriveSessionContextUsage } from "@solir/stave";
import { useI18n, type TranslateFn } from "../i18n";
import { useSlice } from "../primitives/StaveContext";
import { CliBrandIcon } from "./CliBrandIcon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const roundingTolerance = 0.05;
const integerThousands = 100;
const criticalFraction = 0.9;
const warningFraction = 0.7;
const remainingUsageThreshold = 50;
const minimumVisiblePercent = 2;
const minimumRingFraction = 0.02;

const RING_RADIUS = 5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function formatCompactTokens(tokens: number): string {
  if (tokens >= magnitude.million) {
    const val = tokens / magnitude.million;
    if (Math.abs(Math.round(val) - val) < roundingTolerance) return `${Math.round(val)}M`;
    return `${val.toFixed(1)}M`;
  }
  if (tokens >= magnitude.thousand) {
    const val = tokens / magnitude.thousand;
    if (val >= integerThousands || Math.abs(Math.round(val) - val) < roundingTolerance)
      return `${Math.round(val)}k`;
    return `${val.toFixed(1)}k`;
  }
  return String(tokens);
}

function resolveRingColor(fraction: number): string {
  if (fraction >= criticalFraction) return "var(--destructive)";
  if (fraction >= warningFraction) return "#d97706";
  return "var(--primary)";
}

function formatUsageHeadline(percent: number, t: TranslateFn): string {
  if (percent >= remainingUsageThreshold) {
    return t("composer.contextFullLine", { percent });
  }
  return t("composer.contextUsedLine", { percent, remaining: Math.max(0, 100 - percent) });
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
  percent,
  strokeColor,
}: {
  readonly usage: SessionContextUsage;
  readonly fraction: number;
  readonly percent: number;
  readonly strokeColor: string;
}) {
  const { t } = useI18n();
  const windowSize = Math.max(1, usage.contextWindow);
  const remaining = Math.max(0, windowSize - usage.usedTokens);
  const isReported = usage.source === "reported";
  let sourceLabel = t("composer.contextEstimated");
  if (isReported) sourceLabel = t("composer.contextReported");
  const headline = formatUsageHeadline(percent, t);
  const tokensLine = t("composer.contextTokensSummary", {
    used: formatCompactTokens(usage.usedTokens),
    window: formatCompactTokens(windowSize),
  });

  return (
    <PopoverContent align="end" className="w-72 space-y-2.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <CliBrandIcon cliId={usage.cli} className="size-3.5 shrink-0" />
          <span>{t("composer.contextTitle")}</span>
        </div>
        <span className="rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
          {sourceLabel}
        </span>
      </div>

      <div className="space-y-1">
        <div className="text-[12px] font-medium text-foreground">{headline}</div>
        <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
          <span className="truncate">{usage.model}</span>
          <span className="shrink-0 text-foreground/90">{tokensLine}</span>
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full transition-[width] duration-150 ease-out"
            style={{
              width: `${Math.max(minimumVisiblePercent, Math.round(fraction * 100))}%`,
              backgroundColor: strokeColor,
            }}
          />
        </div>
      </div>

      <div className="space-y-1 border-t border-border pt-2 text-[11px]">
        <TokenMetricRow label={t("composer.contextInput")} tokens={usage.inputTokens} />
        {usage.cachedTokens > 0 && (
          <TokenMetricRow label={t("composer.contextCached")} tokens={usage.cachedTokens} />
        )}
        {usage.outputTokens > 0 && (
          <TokenMetricRow label={t("composer.contextOutput")} tokens={usage.outputTokens} />
        )}
        <TokenMetricRow label={t("composer.contextRemaining")} tokens={remaining} />
      </div>

      {!isReported && (
        <p className="m-0 text-[10.5px] leading-snug text-muted-foreground">
          {t("composer.contextEstimatedNote")}
        </p>
      )}
    </PopoverContent>
  );
}

export function ContextUsageBadge() {
  const { t } = useI18n();
  const usage = useSlice(deriveSessionContextUsage);
  const windowSize = Math.max(1, usage.contextWindow);
  const fraction = Math.min(1, Math.max(0, usage.usedTokens / windowSize));
  const percent = Math.round(fraction * 100);
  const dashOffset = RING_CIRCUMFERENCE * (1 - Math.max(minimumRingFraction, fraction));
  const strokeColor = resolveRingColor(fraction);
  const titleText = `${t("composer.contextTitle")} · ${formatUsageHeadline(percent, t)} · ${formatCompactTokens(usage.usedTokens)} / ${formatCompactTokens(windowSize)}`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-context-usage={usage.cli}
          aria-label={t("composer.contextAria")}
          title={titleText}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full px-1.5 font-mono text-[11px] text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <svg
            viewBox="0 0 12 12"
            width="12"
            height="12"
            className="size-3.5 shrink-0 -rotate-90"
            aria-hidden="true"
          >
            <circle
              cx="6"
              cy="6"
              r={RING_RADIUS}
              fill="none"
              stroke="currentColor"
              strokeOpacity="0.2"
              strokeWidth="2"
            />
            <circle
              cx="6"
              cy="6"
              r={RING_RADIUS}
              fill="none"
              stroke={strokeColor}
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
              className="transition-[stroke-dashoffset] duration-150 ease-out"
            />
          </svg>
          {percent > 0 && <span className="tabular-nums">{`${percent}%`}</span>}
        </button>
      </PopoverTrigger>
      <ContextUsagePopoverBody
        usage={usage}
        fraction={fraction}
        percent={percent}
        strokeColor={strokeColor}
      />
    </Popover>
  );
}
