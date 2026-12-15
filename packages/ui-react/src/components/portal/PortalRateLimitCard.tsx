import { ArrowRightLeft, CheckCircle2, Clock, Gauge, X } from "lucide-react";
import type { RateLimitHitSummary, SandboxState } from "@solir/protocol";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/primitives";

function formatResetClock(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function resolveCardClass(autoSwitched: boolean): string {
  if (autoSwitched) {
    return "w-full rounded-2xl border border-primary/30 bg-card/95 p-3.5 shadow-sm";
  }
  return "w-full rounded-2xl border border-[var(--warn)]/35 bg-card/95 p-3.5 shadow-sm";
}

function resolveEyebrow(autoSwitched: boolean, t: TranslateFn): string {
  if (autoSwitched) return t("portal.rateLimitAutoSwitchedEyebrow");
  return t("portal.rateLimitEyebrow");
}

function resolveAutoSwitchChecked(sandbox: SandboxState | null, hit: RateLimitHitSummary): boolean {
  const override = sandbox?.autoSwitchByTool?.[hit.toolId];
  if (override !== undefined) return override;
  return hit.autoSwitchEnabled;
}

function RateLimitAutoSwitchedBody({
  hit,
  fromName,
  toName,
}: {
  readonly hit: RateLimitHitSummary;
  readonly fromName: string;
  readonly toName: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="space-y-2.5">
      <p className="text-xs leading-relaxed text-foreground/90">
        {t("portal.rateLimitAutoSwitchedDesc", { from: fromName, to: toName })}
      </p>
      {hit.message && <p className="text-[11.5px] text-muted-foreground">{hit.message}</p>}
      <div className="flex items-center justify-end">
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="solir-rate-limit-dismiss-btn"
          className="h-7 gap-1 px-2.5 text-xs"
          onClick={() => void dispatch({ kind: "rateLimit.dismiss", sessionId: hit.sessionId })}
        >
          <X className="size-3.5" />
          <span>{t("portal.rateLimitDismiss")}</span>
        </Button>
      </div>
    </div>
  );
}

function RateLimitManualBody({
  hit,
  fromName,
  toName,
  autoSwitchChecked,
}: {
  readonly hit: RateLimitHitSummary;
  readonly fromName: string;
  readonly toName: string;
  readonly autoSwitchChecked: boolean;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const messageText = hit.message || t("portal.rateLimitDefaultMessage", { profile: fromName });
  const hasCandidate = Boolean(hit.nextCandidateProfileId);

  return (
    <div className="space-y-2.5">
      <p className="text-xs leading-relaxed text-foreground/90">{messageText}</p>
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-2">
          <Switch
            data-testid="solir-rate-limit-autoswitch-toggle"
            aria-label={t("portal.rateLimitAutoSwitchLabel")}
            checked={autoSwitchChecked}
            onCheckedChange={(checked) =>
              void dispatch({
                kind: "sandbox.profileSetFailover",
                toolId: hit.toolId,
                autoSwitch: checked,
              })
            }
          />
          <span className="text-[11.5px] text-muted-foreground">
            {t("portal.rateLimitAutoSwitchLabel")}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="solir-rate-limit-wait-btn"
            className="h-7 px-2.5 text-xs"
            onClick={() => void dispatch({ kind: "rateLimit.dismiss", sessionId: hit.sessionId })}
          >
            {t("portal.rateLimitWaitForReset")}
          </Button>
          {hasCandidate && (
            <Button
              type="button"
              size="sm"
              data-testid="solir-rate-limit-switch-resume-btn"
              className="h-7 gap-1.5 px-3 text-xs"
              onClick={() =>
                void dispatch({
                  kind: "sandbox.profileSetActive",
                  profileId: hit.nextCandidateProfileId,
                  sessionId: hit.sessionId,
                  resumeAfterSwitch: true,
                })
              }
            >
              <ArrowRightLeft className="size-3" />
              <span>{t("portal.rateLimitSwitchAndResume", { profile: toName })}</span>
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export function PortalRateLimitCard({ hit }: { readonly hit: RateLimitHitSummary }) {
  const { t } = useI18n();
  const sandbox = useSlice((s) => s.sandbox);
  const fromName = hit.exhaustedProfileName || hit.exhaustedProfileId;
  const toName = hit.nextCandidateProfileName || hit.nextCandidateProfileId;
  const autoSwitchChecked = resolveAutoSwitchChecked(sandbox, hit);
  const eyebrow = resolveEyebrow(hit.autoSwitched, t);

  return (
    <section
      aria-label={eyebrow}
      data-testid="solir-portal-rate-limit-card"
      className={resolveCardClass(hit.autoSwitched)}
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {hit.autoSwitched && <CheckCircle2 className="size-4 shrink-0 text-[var(--ok)]" />}
            {!hit.autoSwitched && <Gauge className="size-4 shrink-0 text-[var(--warn)]" />}
            <span className="text-xs font-semibold text-foreground">{eyebrow}</span>
            {fromName && (
              <Badge variant="warn" data-testid="solir-rate-limit-profile-badge">
                {fromName}
              </Badge>
            )}
          </div>
          {hit.resetAtUnix > 0 && (
            <span
              data-testid="solir-rate-limit-reset-time"
              className="inline-flex items-center gap-1 font-mono text-[11px] text-muted-foreground"
            >
              <Clock className="size-3 shrink-0" />
              <span>
                {t("portal.rateLimitResetAt", { time: formatResetClock(hit.resetAtUnix) })}
              </span>
            </span>
          )}
        </div>

        {hit.autoSwitched && (
          <RateLimitAutoSwitchedBody hit={hit} fromName={fromName} toName={toName} />
        )}
        {!hit.autoSwitched && (
          <RateLimitManualBody
            hit={hit}
            fromName={fromName}
            toName={toName}
            autoSwitchChecked={autoSwitchChecked}
          />
        )}
      </div>
    </section>
  );
}
