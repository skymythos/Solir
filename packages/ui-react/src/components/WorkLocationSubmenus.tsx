import { ArrowLeft, Check, ChevronRight, Cloud, Lock, Monitor, Plus } from "lucide-react";
import type {
  ConnectorClusterProfileSummary,
  ConnectorConnectionStateName,
  ExecutionEnvironmentName,
  SshHostProfileItem,
} from "@solir/protocol";
import { useI18n, type MessageKey } from "../i18n";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { Separator } from "./ui/primitives";
import { sshDotColor, SshHostMenuSection } from "./WorkLocationSshSection";

export function resolveStatusDotColor(
  targetEnv: ExecutionEnvironmentName,
  runtimeMode: string,
  cluster: ConnectorClusterProfileSummary | null,
  sshHost: SshHostProfileItem | null
): string {
  if (targetEnv === "remote" && cluster) return STATE_COLOR_VAR[cluster.state];
  if (targetEnv === "ssh" && sshHost) return sshDotColor(sshHost.state);
  if (runtimeMode === "live") return "var(--ok)";
  return "var(--warn)";
}

export const STATE_COLOR_VAR: Readonly<Record<ConnectorConnectionStateName, string>> = {
  online: "var(--ok)",
  connecting: "var(--warn)",
  offline: "var(--muted-foreground)",
  unpaired: "var(--muted-foreground)",
  disabled_workstation: "var(--destructive)",
  auth_error: "var(--destructive)",
};

const STATE_LABEL_KEY: Readonly<Record<ConnectorConnectionStateName, MessageKey>> = {
  online: "connector.stateOnline",
  connecting: "connector.stateConnecting",
  offline: "connector.stateOffline",
  unpaired: "connector.stateUnpaired",
  disabled_workstation: "connector.stateWorkstation",
  auth_error: "connector.stateAuthError",
};

function rowSelectedClass(selected: boolean): string {
  if (selected) return "bg-accent font-medium text-foreground";
  return "hover:bg-secondary/80 text-foreground";
}

export function PinnedNoticeBody({
  isRemote,
  onStartOpposite,
}: {
  isRemote: boolean;
  onStartOpposite: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-2.5 p-1">
      <div className="flex items-start gap-2 rounded-lg bg-secondary/60 px-2.5 py-2 text-xs text-muted-foreground">
        <Lock className="mt-0.5 size-3.5 shrink-0 text-foreground/70" />
        <span>{t("connector.pinnedNotice")}</span>
      </div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="w-full justify-center text-xs"
        onClick={onStartOpposite}
      >
        {isRemote && t("connector.startOnComputer")}
        {!isRemote && t("connector.startInCloud")}
      </Button>
    </div>
  );
}

export function ClusterListSubmenu({
  profiles,
  activeClusterId,
  onSelectCluster,
  onOpenQuickPair,
  onBack,
}: {
  profiles: readonly ConnectorClusterProfileSummary[];
  activeClusterId: string;
  onSelectCluster: (clusterId: string) => void;
  onOpenQuickPair: () => void;
  onBack: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-1">
      <button
        type="button"
        onClick={onBack}
        className="flex w-full cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-secondary/70 hover:text-foreground"
      >
        <ArrowLeft className="size-3" aria-hidden="true" />
        {t("connector.workLocation")}
      </button>
      <div className="px-2 text-[11px] font-medium text-muted-foreground">
        {t("connector.switchClusterHint")}
      </div>
      <div className="max-h-44 space-y-0.5 overflow-y-auto">
        {profiles.map((prof) => {
          const isSelected = prof.clusterId === activeClusterId;
          return (
            <button
              key={prof.clusterId}
              type="button"
              onClick={() => onSelectCluster(prof.clusterId)}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                rowSelectedClass(isSelected)
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="size-1.5 shrink-0 rounded-full"
                  style={{ backgroundColor: STATE_COLOR_VAR[prof.state] }}
                />
                <span className="truncate">{prof.label}</span>
              </span>
              <span className="shrink-0 text-[10px] text-muted-foreground">
                {t(STATE_LABEL_KEY[prof.state])}
              </span>
            </button>
          );
        })}
      </div>
      <Separator />
      <button
        type="button"
        onClick={onOpenQuickPair}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-primary hover:bg-secondary/80"
      >
        <Plus className="size-3.5" />
        <span>{t("connector.pairNewCluster")}</span>
      </button>
    </div>
  );
}

export function DefaultLocationMenu({
  targetEnv,
  clusterLabel,
  hasProfiles,
  sshHosts,
  activeSshHostId,
  onChooseLocal,
  onChooseCloud,
  onSelectSshHost,
  onOpenQuickPair,
}: {
  targetEnv: ExecutionEnvironmentName;
  clusterLabel: string;
  hasProfiles: boolean;
  sshHosts: readonly SshHostProfileItem[];
  activeSshHostId: string;
  onChooseLocal: () => void;
  onChooseCloud: () => void;
  onSelectSshHost: (hostId: string) => void;
  onOpenQuickPair: () => void;
}) {
  const { t } = useI18n();
  const isLocal = targetEnv === "local";
  const isRemote = targetEnv === "remote";
  return (
    <div className="space-y-1">
      <div className="px-2 py-1 text-[11px] font-semibold text-muted-foreground">
        {t("connector.workLocation")}
      </div>
      <Separator />
      <button
        type="button"
        onClick={onChooseLocal}
        className={cn(
          "flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
          rowSelectedClass(isLocal)
        )}
      >
        <span className="flex items-center gap-2">
          <Monitor className="size-3.5 text-muted-foreground" />
          <span>{t("connector.thisComputer")}</span>
        </span>
        {isLocal && <Check className="size-3.5 text-primary" />}
      </button>
      <button
        type="button"
        onClick={onChooseCloud}
        className={cn(
          "flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
          rowSelectedClass(isRemote)
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Cloud className="size-3.5 shrink-0 text-primary" />
          <span className="truncate">
            {t("connector.cloud")} · {clusterLabel}
          </span>
        </span>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      <SshHostMenuSection
        targetEnv={targetEnv}
        sshHosts={sshHosts}
        activeSshHostId={activeSshHostId}
        onSelectSshHost={onSelectSshHost}
      />
      {hasProfiles && (
        <button
          type="button"
          onClick={onOpenQuickPair}
          className="flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs font-medium text-primary hover:bg-secondary/80"
        >
          <Plus className="size-3.5" />
          <span>{t("connector.pairNewCluster")}</span>
        </button>
      )}
    </div>
  );
}
