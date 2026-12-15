import { useState } from "react";
import { Check, Plus, RefreshCw, Unlink } from "lucide-react";
import type { ConnectorClusterProfileSummary, ConnectorConnectionStateName } from "@solir/protocol";
import { activeConnectorCluster } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";
import { ConnectorDirectoriesCard } from "./ConnectorDirectoriesCard";
import { ImChannelsSettingsCard } from "./ImChannelsSettingsCard";
import { PqcUpdaterSettingsCard } from "./PqcUpdaterSettingsCard";

const SETTINGS_STATE_KEY: Readonly<Record<ConnectorConnectionStateName, MessageKey>> = {
  online: "connector.stateOnline",
  connecting: "connector.stateConnecting",
  offline: "connector.stateOffline",
  unpaired: "connector.stateUnpaired",
  disabled_workstation: "connector.stateWorkstation",
  auth_error: "connector.stateAuthError",
};

function PairClusterCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const busy = useSlice((s) => s.connectorPairingBusy);
  const [endpointUrl, setEndpointUrl] = useState("");
  const [label, setLabel] = useState("");
  const [pairingCode, setPairingCode] = useState("");

  const handlePair = () => {
    if (!endpointUrl.trim() || !pairingCode.trim() || busy) return;
    void dispatch({
      kind: "connector.pair",
      endpointUrl: endpointUrl.trim(),
      label: label.trim(),
      pairingCode: pairingCode.trim(),
    });
  };

  let pairButtonText = t("connector.pairAction");
  if (busy) {
    pairButtonText = t("connector.pairingBusy");
  }

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {t("settings.tabConnector")}
        </h2>
        <p className="text-[13px] text-muted-foreground">{t("connector.unpairedHint")}</p>
      </div>

      <div className="space-y-3 rounded-2xl border border-border/75 bg-card/85 p-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <Input
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            placeholder={t("connector.endpointPlaceholder")}
            aria-label={t("connector.endpointLabel")}
          />
          <Input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder={t("connector.clusterNamePlaceholder")}
            aria-label={t("connector.clusterNameLabel")}
          />
          <Input
            value={pairingCode}
            onChange={(e) => setPairingCode(e.target.value)}
            placeholder={t("connector.pairingCodePlaceholder")}
            aria-label={t("connector.pairingCodeLabel")}
          />
        </div>
        <div className="flex justify-end">
          <Button
            type="button"
            size="sm"
            disabled={busy || !endpointUrl.trim() || !pairingCode.trim()}
            onClick={handlePair}
          >
            <Plus className="mr-1.5 size-3.5" />
            {pairButtonText}
          </Button>
        </div>
      </div>
    </div>
  );
}

function ClusterProfilesListCard({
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
            className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-[13px] font-medium text-foreground">
                  {prof.label}
                </span>
                <span className="text-xs text-muted-foreground">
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
                    void dispatch({
                      kind: "connector.switchCluster",
                      clusterId: prof.clusterId,
                    })
                  }
                >
                  <Check className="mr-1 size-3" />
                  {t("connector.cloud")}
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  void dispatch({
                    kind: "connector.refreshRemote",
                    clusterId: prof.clusterId,
                    page: 1,
                  })
                }
              >
                <RefreshCw className="size-3" />
              </Button>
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

export function ConnectorSettingsSection() {
  const profiles = useSlice((s) => s.connector.profiles);
  const activeCluster = useSlice(activeConnectorCluster);

  return (
    <div className="space-y-6">
      <PairClusterCard />
      {profiles.length > 0 && (
        <ClusterProfilesListCard
          profiles={profiles}
          activeClusterId={activeCluster?.clusterId ?? ""}
        />
      )}
      {activeCluster && <ConnectorDirectoriesCard cluster={activeCluster} />}
      <ImChannelsSettingsCard />
      <PqcUpdaterSettingsCard />
    </div>
  );
}
