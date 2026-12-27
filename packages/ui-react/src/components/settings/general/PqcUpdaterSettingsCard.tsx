import { Loader2, RefreshCw, ShieldCheck } from "lucide-react";
import type { UpdaterStatusSummary } from "@solir/protocol";
import { useI18n, type MessageKey, type TranslateFn } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../../ui/badge";
import { Button } from "../../ui/button";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const UPDATER_STATUS_KEY: Readonly<Record<string, MessageKey>> = {
  idle: "updater.statusIdle",
  up_to_date: "updater.statusUpToDate",
  available: "updater.statusAvailable",
  update_available: "updater.statusAvailable",
  staged: "updater.statusStaged",
  error: "updater.statusError",
  rejected: "updater.statusError",
  stage_rejected: "updater.statusError",
};

const UPDATER_STATUS_VARIANT: Readonly<Record<string, BadgeVariant>> = {
  idle: "secondary",
  up_to_date: "ok",
  available: "default",
  update_available: "default",
  staged: "ok",
  error: "destructive",
  rejected: "destructive",
  stage_rejected: "destructive",
};

function resolveStatusLabel(status: UpdaterStatusSummary | null, t: TranslateFn): string {
  const code = status?.status ?? "idle";
  const key = UPDATER_STATUS_KEY[code];
  if (key) return t(key);
  return code;
}

function resolveStatusVariant(status: UpdaterStatusSummary | null): BadgeVariant {
  const code = status?.status ?? "idle";
  return UPDATER_STATUS_VARIANT[code] ?? "secondary";
}

function resolveVerificationBadge(
  status: UpdaterStatusSummary | null,
  t: TranslateFn
): { readonly variant: BadgeVariant; readonly label: string } {
  if (status?.verifiedDualPqc) {
    return { variant: "ok", label: t("updater.dualSigVerified") };
  }
  return { variant: "outline", label: t("updater.dualSigPending") };
}

function resolveCheckButtonText(busy: boolean, t: TranslateFn): string {
  if (busy) return t("updater.checkingAction");
  return t("updater.checkAction");
}

function formatStagedDisplay(status: UpdaterStatusSummary | null, t: TranslateFn): string {
  if (!status?.stagedVersion) return t("updater.noneValue");
  if (status.stageDir) return `${status.stagedVersion} · ${status.stageDir}`;
  return status.stagedVersion;
}

function PqcUpdaterFooter(props: {
  readonly checkedAt?: string;
  readonly busy: boolean;
  readonly onCheck: () => void;
}) {
  const { checkedAt, busy, onCheck } = props;
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <span className="text-xs text-muted-foreground">
        {checkedAt && `${t("updater.checkedAtPrefix")}: ${checkedAt}`}
      </span>
      <Button
        type="button"
        size="sm"
        disabled={busy}
        data-testid="solir-updater-check-btn"
        onClick={onCheck}
        className="h-7 gap-1.5 px-2.5 text-xs"
      >
        {busy && <Loader2 className="size-3 animate-spin" />}
        {!busy && <RefreshCw className="size-3" />}
        <span>{resolveCheckButtonText(busy, t)}</span>
      </Button>
    </div>
  );
}

export function PqcUpdaterSettingsCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const status = useSlice((s) => s.updaterStatus);
  const busy = useSlice((s) => s.updaterBusy);
  const currentVersion = status?.currentVersion || t("updater.unknownVersion");
  const latestVersion = status?.latestVersion || t("updater.noneValue");
  const stagedDisplay = formatStagedDisplay(status, t);
  const verification = resolveVerificationBadge(status, t);

  return (
    <section data-testid="solir-pqc-updater-card" className="space-y-3">
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("updater.title")}
          </h3>
          <span
            data-testid="solir-updater-pqc-badge"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ok)]"
          >
            <ShieldCheck className="size-3.5" />
            <span>{t("updater.dualSigBadge")}</span>
          </span>
        </div>
        <p className="text-[13px] text-muted-foreground">{t("updater.subtitle")}</p>
      </div>

      <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85 text-[13px]">
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("updater.currentVersionLabel")}</span>
          <span
            data-testid="solir-updater-current-version"
            className="font-mono text-xs text-foreground"
          >
            {currentVersion}
          </span>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("updater.latestVersionLabel")}</span>
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="solir-updater-latest-version"
              className="font-mono text-xs text-foreground"
            >
              {latestVersion}
            </span>
            <Badge variant={verification.variant} data-testid="solir-updater-verified-badge">
              {verification.label}
            </Badge>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("updater.stagedVersionLabel")}</span>
          <span
            data-testid="solir-updater-staged-version"
            className="truncate font-mono text-xs text-foreground"
          >
            {stagedDisplay}
          </span>
        </div>
        <div className="flex items-center justify-between gap-3 px-4 py-3">
          <span className="text-muted-foreground">{t("updater.statusLabel")}</span>
          <Badge variant={resolveStatusVariant(status)} data-testid="solir-updater-status-badge">
            {resolveStatusLabel(status, t)}
          </Badge>
        </div>
        {status?.detail && (
          <div
            data-testid="solir-updater-detail"
            className="px-4 py-2.5 text-xs text-muted-foreground"
          >
            {status.detail}
          </div>
        )}
        <PqcUpdaterFooter
          checkedAt={status?.checkedAt}
          busy={busy}
          onCheck={() => void dispatch({ kind: "updater.check" })}
        />
      </div>
    </section>
  );
}
