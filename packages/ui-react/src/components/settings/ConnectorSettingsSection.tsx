import { activeConnectorCluster } from "@solir/stave";
import { useSlice } from "../../primitives/StaveContext";
import { ConnectorCapabilitiesCard } from "./ConnectorCapabilitiesCard";
import { ConnectorClusterHeroCard } from "./ConnectorClusterHeroCard";
import { ConnectorDirectoriesCard } from "./ConnectorDirectoriesCard";
import { ConnectorMaterialsSyncCard } from "./ConnectorMaterialsSyncCard";

export function ConnectorSettingsSection() {
  const activeCluster = useSlice(activeConnectorCluster);

  return (
    <div className="space-y-6">
      <ConnectorClusterHeroCard />
      {activeCluster && <ConnectorDirectoriesCard cluster={activeCluster} />}
      <ConnectorMaterialsSyncCard activeCluster={activeCluster} />
      {activeCluster && <ConnectorCapabilitiesCard cluster={activeCluster} />}
    </div>
  );
}
