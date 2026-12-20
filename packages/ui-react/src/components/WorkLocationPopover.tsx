import { useState } from "react";
import { Cloud, Lock, Monitor, Server } from "lucide-react";
import type {
  ConnectorClusterProfileSummary,
  ExecutionEnvironmentName,
  SshHostProfileItem,
} from "@solir/protocol";
import {
  activeConnectorCluster,
  isSessionLocationPinned,
  resolvedTargetClusterId,
  resolvedTargetEnv,
  resolvedTargetSshHostId,
} from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  ClusterListSubmenu,
  DefaultLocationMenu,
  PinnedNoticeBody,
  resolveStatusDotColor,
} from "./WorkLocationSubmenus";

function triggerBadgeClass(isRemote: boolean): string {
  if (isRemote) {
    return "inline-flex h-6 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-md bg-primary/10 px-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:bg-primary/16";
  }
  return "inline-flex h-6 max-w-[180px] cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary/75 hover:text-foreground";
}

function TriggerLabel({
  targetEnv,
  clusterLabel,
  sshHostLabel,
  pinned,
}: {
  targetEnv: ExecutionEnvironmentName;
  clusterLabel: string;
  sshHostLabel: string;
  pinned: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      {targetEnv === "remote" && <Cloud className="size-3 shrink-0 text-primary" />}
      {targetEnv === "ssh" && <Server className="size-3 shrink-0 text-primary" />}
      {targetEnv === "local" && <Monitor className="size-3 shrink-0" />}
      {targetEnv === "remote" && (
        <span className="truncate">
          {t("connector.cloud")} · {clusterLabel}
        </span>
      )}
      {targetEnv === "ssh" && (
        <span className="truncate">
          {t("ssh.title")} · {sshHostLabel}
        </span>
      )}
      {targetEnv === "local" && <span className="truncate">{t("connector.thisComputer")}</span>}
      {pinned && <Lock className="size-2.5 shrink-0 opacity-70" />}
    </>
  );
}

function PopoverBody({
  pinned,
  pickingCluster,
  targetEnv,
  clusterLabel,
  profiles,
  activeClusterId,
  sshHosts,
  activeSshHostId,
  onStartOpposite,
  onSelectCluster,
  onSelectSshHost,
  onOpenQuickPair,
  onBack,
  onChooseLocal,
  onChooseCloud,
}: {
  pinned: boolean;
  pickingCluster: boolean;
  targetEnv: ExecutionEnvironmentName;
  clusterLabel: string;
  profiles: readonly ConnectorClusterProfileSummary[];
  activeClusterId: string;
  sshHosts: readonly SshHostProfileItem[];
  activeSshHostId: string;
  onStartOpposite: () => void;
  onSelectCluster: (clusterId: string) => void;
  onSelectSshHost: (hostId: string) => void;
  onOpenQuickPair: () => void;
  onBack: () => void;
  onChooseLocal: () => void;
  onChooseCloud: () => void;
}) {
  const isRemote = targetEnv === "remote";
  if (pinned) {
    return <PinnedNoticeBody isRemote={isRemote} onStartOpposite={onStartOpposite} />;
  }
  if (pickingCluster) {
    return (
      <ClusterListSubmenu
        profiles={profiles}
        activeClusterId={activeClusterId}
        onSelectCluster={onSelectCluster}
        onOpenQuickPair={onOpenQuickPair}
        onBack={onBack}
      />
    );
  }
  return (
    <DefaultLocationMenu
      targetEnv={targetEnv}
      clusterLabel={clusterLabel}
      hasProfiles={profiles.length > 0}
      sshHosts={sshHosts}
      activeSshHostId={activeSshHostId}
      onChooseLocal={onChooseLocal}
      onChooseCloud={onChooseCloud}
      onSelectSshHost={onSelectSshHost}
      onOpenQuickPair={onOpenQuickPair}
    />
  );
}

function useWorkLocationPickerState() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const runtimeMode = useSlice((s) => s.runtimeMode);
  const profiles = useSlice((s) => s.connector.profiles);
  const sshHosts = useSlice((s) => s.sshHosts);
  const cluster = useSlice(activeConnectorCluster);
  const targetEnv = useSlice(resolvedTargetEnv);
  const targetClusterId = useSlice(resolvedTargetClusterId);
  const targetSshHostId = useSlice(resolvedTargetSshHostId);
  const pinned = useSlice(isSessionLocationPinned);
  const activeSshHost = sshHosts.find((h) => h.id === targetSshHostId) ?? null;
  const clusterLabel = cluster?.label ?? t("connector.defaultCluster");
  const sshHostLabel = activeSshHost?.name ?? activeSshHost?.host ?? t("ssh.title");
  return {
    dispatch,
    t,
    profiles,
    sshHosts,
    cluster,
    targetEnv,
    targetClusterId,
    targetSshHostId,
    pinned,
    clusterLabel,
    sshHostLabel,
    isElevated: targetEnv === "remote" || targetEnv === "ssh",
    dotColor: resolveStatusDotColor(targetEnv, runtimeMode, cluster, activeSshHost),
  };
}

export function WorkLocationPopover() {
  const st = useWorkLocationPickerState();
  const { dispatch, t, profiles, cluster } = st;
  const [open, setOpen] = useState(false);
  const [pickingCluster, setPickingCluster] = useState(false);

  const chooseLocal = () => {
    void dispatch({ kind: "connector.setTargetEnv", env: "local" });
    setOpen(false);
  };
  const selectSshHost = (hostId: string) => {
    void dispatch({ kind: "connector.setTargetEnv", env: "ssh", sshHostId: hostId });
    setOpen(false);
  };
  const handleCloudRow = () => {
    if (profiles.length === 0) {
      setOpen(false);
      void dispatch({ kind: "connector.setQuickPairModal", open: true });
      return;
    }
    if (profiles.length === 1 && cluster) {
      void dispatch({
        kind: "connector.setTargetEnv",
        env: "remote",
        clusterId: cluster.clusterId,
      });
      setOpen(false);
      return;
    }
    setPickingCluster(true);
  };
  const selectCluster = (clusterId: string) => {
    void dispatch({ kind: "connector.switchCluster", clusterId });
    setPickingCluster(false);
    setOpen(false);
  };
  const { sshHosts, targetEnv, targetClusterId, targetSshHostId, pinned } = st;
  const { clusterLabel, sshHostLabel, isElevated, dotColor } = st;

  const openQuickPair = () => {
    setPickingCluster(false);
    setOpen(false);
    void dispatch({ kind: "connector.setQuickPairModal", open: true });
  };
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setPickingCluster(false);
  };
  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("connector.workLocation")}
          className={triggerBadgeClass(isElevated)}
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: dotColor }}
            aria-hidden="true"
          />
          <TriggerLabel
            targetEnv={targetEnv}
            clusterLabel={clusterLabel}
            sshHostLabel={sshHostLabel}
            pinned={pinned}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 p-2">
        <PopoverBody
          pinned={pinned}
          pickingCluster={pickingCluster}
          targetEnv={targetEnv}
          clusterLabel={clusterLabel}
          profiles={profiles}
          activeClusterId={targetClusterId}
          sshHosts={sshHosts}
          activeSshHostId={targetSshHostId}
          onStartOpposite={() => {
            setOpen(false);
            void dispatch({ kind: "connector.startOppositeEnvSession" });
          }}
          onSelectCluster={selectCluster}
          onSelectSshHost={selectSshHost}
          onOpenQuickPair={openQuickPair}
          onBack={() => setPickingCluster(false)}
          onChooseLocal={chooseLocal}
          onChooseCloud={handleCloudRow}
        />
      </PopoverContent>
    </Popover>
  );
}
