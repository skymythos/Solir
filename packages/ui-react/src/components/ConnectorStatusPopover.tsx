import { Cloud, FolderGit2, RefreshCw } from "lucide-react";
import type { ConnectorConnectionStateName } from "@solir/protocol";
import { activeConnectorCluster } from "@solir/stave";
import { useI18n, type MessageKey } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Separator } from "./ui/primitives";

const TOP_STATE_DOT: Readonly<Record<ConnectorConnectionStateName, string>> = {
  online: "var(--ok)",
  connecting: "var(--warn)",
  offline: "var(--muted-foreground)",
  unpaired: "var(--muted-foreground)",
  disabled_workstation: "var(--destructive)",
  auth_error: "var(--destructive)",
};

const TOP_STATE_KEY: Readonly<Record<ConnectorConnectionStateName, MessageKey>> = {
  online: "connector.stateOnline",
  connecting: "connector.stateConnecting",
  offline: "connector.stateOffline",
  unpaired: "connector.stateUnpaired",
  disabled_workstation: "connector.stateWorkstation",
  auth_error: "connector.stateAuthError",
};

export function ConnectorStatusPopover() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const profilesCount = useSlice((s) => s.connector.profiles.length);
  const cluster = useSlice(activeConnectorCluster);
  const loading = useSlice((s) => s.connectorRemoteLoading);

  if (profilesCount === 0 || !cluster) return null;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("connector.cloud")}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-foreground/85 transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: TOP_STATE_DOT[cluster.state] }}
            aria-hidden="true"
          />
          <Cloud className="size-3.5 text-primary" />
          <span className="max-w-28 truncate">{cluster.label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 space-y-2.5 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-foreground">{cluster.label}</div>
            <div className="truncate font-mono text-[10.5px] text-muted-foreground">
              {cluster.endpointUrl}
            </div>
          </div>
          <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[10.5px] font-medium text-foreground">
            {t(TOP_STATE_KEY[cluster.state])}
          </span>
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <FolderGit2 className="size-3.5" />
            <span>{t("connector.authorizedDirsTitle")}</span>
          </span>
          <span className="font-mono font-medium text-foreground">
            {cluster.directories.length}
          </span>
        </div>
        <Separator />
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() =>
              void dispatch({
                kind: "connector.refreshRemote",
                clusterId: cluster.clusterId,
                page: 1,
              })
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs text-foreground/85 hover:bg-secondary/80"
          >
            <RefreshCw className="size-3" />
            <span>{t("connector.refreshAction")}</span>
          </button>
          <button
            type="button"
            onClick={() => void dispatch({ kind: "nav.setSettingsSection", section: "connector" })}
            className="cursor-pointer rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-secondary/80"
          >
            {t("connector.openSettings")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
