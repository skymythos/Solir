import { AlertTriangle, Check, Cloud, Laptop, RefreshCw, Unlink } from "lucide-react";
import type { ConnectorClusterProfileSummary, ConnectorConnectionStateName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

const SETTINGS_STATE_KEY: Readonly<Record<ConnectorConnectionStateName, MessageKey>> = {
  online: "connector.stateOnline",
  connecting: "connector.stateConnecting",
  offline: "connector.stateOffline",
  unpaired: "connector.stateUnpaired",
  disabled_workstation: "connector.stateWorkstation",
  auth_error: "connector.stateAuthError",
};

const STATE_BADGE_CLASS: Readonly<Record<ConnectorConnectionStateName, string>> = {
  online: "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
  connecting: "border-sky-500/30 bg-sky-500/10 text-sky-600 dark:text-sky-400",
  offline: "border-border bg-secondary/70 text-muted-foreground",
  unpaired: "border-border bg-secondary/70 text-muted-foreground",
  disabled_workstation: "border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  auth_error: "border-destructive/35 bg-destructive/10 text-destructive",
};

export function ActiveClusterCard({ cluster }: { cluster: ConnectorClusterProfileSummary }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const hasFailureReason =
    Boolean(cluster.statusReason) &&
    (cluster.state === "offline" || cluster.state === "auth_error");

  return (
    <div className="space-y-3 rounded-2xl border border-border/75 bg-card/85 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Cloud className="size-4 shrink-0 text-primary" />
            <span className="truncate text-sm font-semibold text-foreground">{cluster.label}</span>
            <span
              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATE_BADGE_CLASS[cluster.state]}`}
            >
              {t(SETTINGS_STATE_KEY[cluster.state])}
            </span>
          </div>
          <div className="truncate font-mono text-xs text-muted-foreground">
            {cluster.endpointUrl}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {cluster.deviceName && (
              <span className="inline-flex items-center gap-1">
                <Laptop className="size-3" />
                {cluster.deviceName}
              </span>
            )}
            {cluster.workspaceId && (
              <span>
                {t("connector.workspaceLabel")}:{" "}
                <span className="font-mono">{cluster.workspaceId}</span>
              </span>
            )}
            {(cluster.userDisplayName || cluster.userEmail) && (
              <span>{cluster.userDisplayName || cluster.userEmail}</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              void dispatch({
                kind: "connector.refreshRemote",
                clusterId: cluster.clusterId,
                page: 1,
              })
            }
          >
            <RefreshCw className="mr-1.5 size-3.5" />
            {t("connector.refreshAction")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              void dispatch({ kind: "connector.unpair", clusterId: cluster.clusterId })
            }
          >
            <Unlink className="mr-1.5 size-3.5 text-destructive" />
            {t("connector.unpairAction")}
          </Button>
        </div>
      </div>

      {cluster.state === "disabled_workstation" && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <div className="space-y-0.5">
            <div className="font-medium">{t("connector.workstationDisabledTitle")}</div>
            <p className="text-[11px] opacity-90">{t("connector.workstationDisabledDesc")}</p>
          </div>
        </div>
      )}

      {hasFailureReason && (
        <div className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          <span>{cluster.statusReason}</span>
        </div>
      )}
    </div>
  );
}

export function ClusterProfilesList({
  profiles,
  activeClusterId,
}: {
  profiles: readonly ConnectorClusterProfileSummary[];
  activeClusterId: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div className="divide-y divide-border/55 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
      {profiles.map((prof) => {
        const isActive = prof.clusterId === activeClusterId;
        return (
          <div
            key={prof.clusterId}
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-xs font-medium text-foreground">{prof.label}</span>
                <span className="text-[11px] text-muted-foreground">
                  {t(SETTINGS_STATE_KEY[prof.state])}
                </span>
              </div>
              <div className="truncate font-mono text-[11px] text-muted-foreground">
                {prof.endpointUrl}
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              {!isActive && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void dispatch({ kind: "connector.switchCluster", clusterId: prof.clusterId })
                  }
                >
                  <Check className="mr-1 size-3" />
                  {t("connector.switchClusterAction")}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void dispatch({ kind: "connector.unpair", clusterId: prof.clusterId })
                }
              >
                <Unlink className="mr-1 size-3 text-destructive" />
                {t("connector.unpairAction")}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
