import { useState } from "react";
import { useI18n } from "../../../i18n";
import { useSlice } from "../../../primitives/StaveContext";
import { DecisionSettings } from "./DecisionSettings";
import { MaasCliRoutingCards } from "./MaasCliRoutingCards";
import { MaasGatewayPanel } from "./MaasGatewayPanel";
import { MaasModelMatrix } from "./MaasModelMatrix";

export function MaasSettingsSection() {
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const [selectedId, setSelectedId] = useState("");
  const providers = maas.providers.filter((p) => p.connectorType !== "decision");
  const activeProvider = providers.find((p) => p.id === selectedId) ?? providers[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {t("maas.title")}
        </h2>
        <p className="text-[13px] text-muted-foreground">{t("maas.subtitle")}</p>
      </div>

      <DecisionSettings />
      <MaasCliRoutingCards />
      <MaasGatewayPanel
        providers={providers}
        selectedId={activeProvider?.id ?? ""}
        onSelectId={setSelectedId}
      />
      {activeProvider && <MaasModelMatrix provider={activeProvider} />}
    </div>
  );
}
