import { cn } from "../../../lib/utils";
import { MonitorCog, RefreshCw, ShieldAlert } from "lucide-react";
import { computerUseAccess, type ComputerUseHostStatus } from "@solir/native-spec";
import { useI18n, type MessageKey } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/primitives";

function resolveStatusKey(
  host: ComputerUseHostStatus | null,
  enabled: boolean,
  busy: boolean
): MessageKey {
  if (busy) return "settings.computerUseStatusChecking";
  if (!host) return "settings.computerUseStatusDesktopOnly";
  const access = computerUseAccess(host);
  if (access === "unavailable" || enabled !== host.running)
    return "settings.computerUseStatusUnavailable";
  if (!enabled) return "settings.computerUseStatusStopped";
  if (access === "permissionsRequired") return "settings.computerUseStatusPermissions";
  return "settings.computerUseStatusRunning";
}

function PermissionPill(props: { readonly label: string; readonly granted: boolean }) {
  const { t } = useI18n();
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium",
        props.granted && "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]",
        !props.granted && "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
      )}
    >
      <span>{props.label}:</span>
      <span>
        {props.granted && t("settings.computerUsePermGranted")}
        {!props.granted && t("settings.computerUsePermMissing")}
      </span>
    </span>
  );
}

function PermissionActions({
  host,
  busy,
  status,
}: {
  readonly host: ComputerUseHostStatus | null;
  readonly busy: boolean;
  readonly status: MessageKey;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  if (!host || (!host.requiresPermissions && status !== "settings.computerUseStatusUnavailable"))
    return null;
  const missing = computerUseAccess(host) === "permissionsRequired";
  return (
    <div className="space-y-2 rounded-lg border border-border bg-secondary/40 p-2.5">
      {missing && (
        <p className="text-xs text-muted-foreground">{t("settings.computerUsePermNote")}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {missing && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void dispatch({ kind: "computerUse.requestPermissions" })}
          >
            {t("settings.computerUseGrantButton")}
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => void dispatch({ kind: "computerUse.refreshStatus" })}
        >
          <RefreshCw className="mr-1.5 size-3.5" />
          {t("settings.computerUseRefreshButton")}
        </Button>
      </div>
    </div>
  );
}

export function ComputerUseSettingsCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const enabled = useSlice((s) => s.sandbox?.computerUse.enabled ?? false);
  const host = useSlice((s) => s.computerUseHost);
  const busy = useSlice((s) => s.computerUseBusy);
  const status = resolveStatusKey(host, enabled, busy);
  const ready = status === "settings.computerUseStatusRunning";

  return (
    <div className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <MonitorCog className="size-4 text-primary" />
            <span className="text-xs font-semibold text-foreground">
              {t("settings.computerUseTitle")}
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.computerUseDesc")}</p>
        </div>
        <Switch
          aria-label={t("settings.computerUseTitle")}
          checked={enabled}
          disabled={busy || !host || (!enabled && !host.available)}
          onCheckedChange={(checked) =>
            void dispatch({ kind: "sandbox.setComputerUse", enabled: checked })
          }
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span
          className={cn(
            "rounded-md border px-2 py-0.5 font-medium",
            ready && "border-[var(--ok)]/30 bg-[var(--ok)]/10 text-[var(--ok)]",
            !ready && "border-border bg-secondary text-muted-foreground"
          )}
        >
          {t(status)}
        </span>
        <span className="rounded-md border border-border bg-secondary/60 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
          {t("settings.computerUseModeBadge")}
        </span>
        {host?.requiresPermissions && (
          <>
            <PermissionPill
              label={t("settings.computerUseAxLabel")}
              granted={host.accessibilityGranted}
            />
            <PermissionPill
              label={t("settings.computerUseSrLabel")}
              granted={host.screenRecordingGranted}
            />
          </>
        )}
      </div>

      {host?.error && (
        <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
          <ShieldAlert className="size-3.5 shrink-0" />
          <span className="break-all">{host.error}</span>
        </div>
      )}

      <PermissionActions host={host} busy={busy} status={status} />
    </div>
  );
}
