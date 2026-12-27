import { useState } from "react";
import { useI18n } from "../../../i18n";
import { useSlice } from "../../../primitives/StaveContext";
import { MaasCliRoutingCards } from "./MaasCliRoutingCards";
import { MaasGatewayPanel } from "./MaasGatewayPanel";
import { MaasModelMatrix } from "./MaasModelMatrix";

export function MaasSettingsSection() {
  const { t } = useI18n();
  const maas = useSlice((s) => s.maas);
  const [selectedId, setSelectedId] = useState("");
  const activeProvider =
    maas.providers.find((p) => p.id === selectedId) ?? maas.providers[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h2 className="font-sans text-[15px] font-semibold tracking-[-0.01em] text-foreground">
          {t("maas.title")}
        </h2>
        <p className="text-[13px] text-muted-foreground">{t("maas.subtitle")}</p>
      </div>

      <MaasCliRoutingCards />
      <MaasGatewayPanel
        providers={maas.providers}
        selectedId={activeProvider?.id ?? ""}
        onSelectId={setSelectedId}
      />
      {activeProvider && <MaasModelMatrix provider={activeProvider} />}
    </div>
  );
}
