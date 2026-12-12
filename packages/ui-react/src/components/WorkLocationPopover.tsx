import { useState } from "react";
import { Cloud, Lock, Monitor } from "lucide-react";
import type { ConnectorClusterProfileSummary } from "@solir/protocol";
import {
  activeConnectorCluster,
  isSessionLocationPinned,
  resolvedTargetClusterId,
  resolvedTargetEnv,
} from "@solir/stave";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import {
  ClusterListSubmenu,
  DefaultLocationMenu,
  PinnedNoticeBody,
  STATE_COLOR_VAR,
} from "./WorkLocationSubmenus";

function triggerBadgeClass(isRemote: boolean): string {
  if (isRemote) {
    return "inline-flex h-6 max-w-[200px] cursor-pointer items-center gap-1.5 rounded-md bg-primary/10 px-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:bg-primary/16";
  }
  return "inline-flex h-6 max-w-[180px] cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-secondary/75 hover:text-foreground";
}

function resolveStatusDotColor(
  isRemote: boolean,
  runtimeMode: string,
  cluster: ConnectorClusterProfileSummary | null
): string {
  if (isRemote && cluster) {
    return STATE_COLOR_VAR[cluster.state];
  }
  if (runtimeMode === "live") return "var(--ok)";
  return "var(--warn)";
}

function TriggerLabel({
  isRemote,
  clusterLabel,
  pinned,
}: {
  isRemote: boolean;
  clusterLabel: string;
  pinned: boolean;
}) {
  const { t } = useI18n();
  return (
    <>
      {isRemote && <Cloud className="size-3 shrink-0 text-primary" />}
      {!isRemote && <Monitor className="size-3 shrink-0" />}
      {isRemote && (
        <span className="truncate">
          {t("connector.cloud")} · {clusterLabel}
        </span>
      )}
      {!isRemote && <span className="truncate">{t("connector.thisComputer")}</span>}
      {pinned && <Lock className="size-2.5 shrink-0 opacity-70" />}
    </>
  );
}

function PopoverBody({
  pinned,
  pickingCluster,
  isRemote,
  clusterLabel,
  profiles,
  activeClusterId,
  onStartOpposite,
  onSelectCluster,
  onOpenQuickPair,
  onBack,
  onChooseLocal,
  onChooseCloud,
}: {
  pinned: boolean;
  pickingCluster: boolean;
  isRemote: boolean;
  clusterLabel: string;
  profiles: readonly ConnectorClusterProfileSummary[];
  activeClusterId: string;
  onStartOpposite: () => void;
  onSelectCluster: (clusterId: string) => void;
  onOpenQuickPair: () => void;
  onBack: () => void;
  onChooseLocal: () => void;
  onChooseCloud: () => void;
}) {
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
      isRemote={isRemote}
      clusterLabel={clusterLabel}
      hasProfiles={profiles.length > 0}
      onChooseLocal={onChooseLocal}
      onChooseCloud={onChooseCloud}
      onOpenQuickPair={onOpenQuickPair}
    />
  );
}

export function WorkLocationPopover() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const runtimeMode = useSlice((s) => s.runtimeMode);
  const profiles = useSlice((s) => s.connector.profiles);
  const cluster = useSlice(activeConnectorCluster);
  const targetEnv = useSlice(resolvedTargetEnv);
  const targetClusterId = useSlice(resolvedTargetClusterId);
  const pinned = useSlice(isSessionLocationPinned);
  const [open, setOpen] = useState(false);
  const [pickingCluster, setPickingCluster] = useState(false);

  const isRemote = targetEnv === "remote";
  const clusterLabel = cluster?.label ?? t("connector.defaultCluster");
  const dotColor = resolveStatusDotColor(isRemote, runtimeMode, cluster);

  const chooseLocal = () => {
    void dispatch({ kind: "connector.setTargetEnv", env: "local" });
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
          className={triggerBadgeClass(isRemote)}
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: dotColor }}
            aria-hidden="true"
          />
          <TriggerLabel isRemote={isRemote} clusterLabel={clusterLabel} pinned={pinned} />
        </button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-72 p-2">
        <PopoverBody
          pinned={pinned}
          pickingCluster={pickingCluster}
          isRemote={isRemote}
          clusterLabel={clusterLabel}
          profiles={profiles}
          activeClusterId={targetClusterId}
          onStartOpposite={() => {
            setOpen(false);
            void dispatch({ kind: "connector.startOppositeEnvSession" });
          }}
          onSelectCluster={selectCluster}
          onOpenQuickPair={openQuickPair}
          onBack={() => setPickingCluster(false)}
          onChooseLocal={chooseLocal}
          onChooseCloud={handleCloudRow}
        />
      </PopoverContent>
    </Popover>
  );
}
