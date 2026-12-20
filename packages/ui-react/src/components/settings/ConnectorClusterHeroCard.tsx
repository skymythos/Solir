import { useState } from "react";
import { Plus } from "lucide-react";
import { activeConnectorCluster } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ConnectorPairForm } from "../ConnectorPairForm";
import { Button } from "../ui/button";
import { ActiveClusterCard, ClusterProfilesList } from "./ConnectorClusterProfiles";

export function ConnectorClusterHeroCard() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const profiles = useSlice((s) => s.connector.profiles);
  const activeCluster = useSlice(activeConnectorCluster);
  const prefill = useSlice((s) => s.connectorDeepLinkPrefill);
  const [showAddForm, setShowAddForm] = useState(false);
  const formVisible = !activeCluster || showAddForm || Boolean(prefill);
  const close = () => {
    setShowAddForm(false);
    void dispatch({ kind: "connector.clearDeepLinkPrefill" });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
            {t("settings.tabConnector")}
          </h2>
          <p className="text-[13px] text-muted-foreground">{t("connector.unpairedHint")}</p>
        </div>
        {!formVisible && (
          <Button type="button" variant="outline" size="sm" onClick={() => setShowAddForm(true)}>
            <Plus className="mr-1.5 size-3.5" />
            {t("connector.pairNewCluster")}
          </Button>
        )}
      </div>
      {activeCluster && <ActiveClusterCard cluster={activeCluster} />}
      {formVisible && (
        <div className="rounded-2xl border border-border/75 bg-card/85 p-4">
          <ConnectorPairForm
            onSubmit={close}
            key={prefill?.receivedAtMs}
            initial={prefill}
            canCancel={Boolean(activeCluster || prefill)}
            onClose={close}
          />
        </div>
      )}
      {profiles.length > 1 && activeCluster && (
        <ClusterProfilesList profiles={profiles} activeClusterId={activeCluster.clusterId} />
      )}
    </div>
  );
}
