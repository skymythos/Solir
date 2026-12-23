import { LayoutGrid } from "lucide-react";
import type { PluginEntryItem, PluginPanelItem, PluginPanelSlotName } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { PluginPanelCard } from "./PluginPanelCard";

interface ActivePluginPanelEntry {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly installedAt?: number;
  readonly panel: PluginPanelItem;
}

const SLOT_CONTAINER_CLASSES: Readonly<Record<PluginPanelSlotName, string>> = {
  sidebar_tab: "space-y-2 pt-1",
  workbench_tab:
    "mt-2 shrink-0 max-h-72 space-y-2 overflow-y-auto border-t border-border/70 pt-2.5",
  settings_card: "space-y-3 border-t border-border/70 pt-5",
};

const SLOT_GRID_CLASSES: Readonly<Record<PluginPanelSlotName, string>> = {
  sidebar_tab: "space-y-2",
  workbench_tab: "grid grid-cols-1 gap-2.5",
  settings_card: "grid grid-cols-1 gap-3 sm:grid-cols-2",
};

export function panelTarget(entry: ActivePluginPanelEntry) {
  return "plugin:" + encodeURIComponent(entry.pluginId) + ":" + encodeURIComponent(entry.panel.id);
}

export function collectActivePanels(
  plugins: readonly PluginEntryItem[],
  slot?: PluginPanelSlotName
): readonly ActivePluginPanelEntry[] {
  return plugins
    .filter((plugin) => plugin.installed && plugin.enabled && plugin.panels.length > 0)
    .flatMap((plugin) =>
      plugin.panels
        .filter((panel) => !slot || panel.slot === slot)
        .map((panel) => ({
          pluginId: plugin.id,
          pluginName: plugin.name,
          installedAt: Date.parse(plugin.installedAt ?? ""),
          panel,
        }))
    );
}

export function PluginSlotPanels({
  slot,
  projectId,
}: {
  readonly slot: PluginPanelSlotName;
  readonly projectId?: string | null;
}) {
  const { t } = useI18n();
  const plugins = useSlice((s) => s.plugins);
  const entries = collectActivePanels(plugins, slot);

  if (entries.length === 0) {
    return null;
  }

  return (
    <section
      data-testid={`solir-plugin-slot-${slot}`}
      aria-label={t("market.pluginSlotHeading")}
      className={SLOT_CONTAINER_CLASSES[slot]}
    >
      <div className="flex items-center gap-1.5 px-1">
        <LayoutGrid className="size-3.5 text-primary" aria-hidden="true" />
        <h2 className="font-sans text-xs font-semibold text-foreground">
          {t("market.pluginSlotHeading")}
        </h2>
      </div>

      <div className={SLOT_GRID_CLASSES[slot]}>
        {entries.map(({ pluginId, pluginName, panel }) => (
          <PluginPanelCard
            key={`${pluginId}:${panel.id}`}
            pluginId={pluginId}
            pluginName={pluginName}
            panel={panel}
            projectId={projectId}
            compact={slot === "sidebar_tab"}
          />
        ))}
      </div>
    </section>
  );
}

export function MarketPluginPanelRenderer({
  plugins,
  projectId,
}: {
  readonly plugins: readonly PluginEntryItem[];
  readonly projectId?: string | null;
}) {
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const entries = collectActivePanels(plugins);

  if (entries.length === 0) {
    return null;
  }

  const resolvedProjectId = projectId ?? activeProjectId;

  return (
    <section data-testid="solir-plugin-panels-section" className="space-y-3">
      <div className="flex items-center gap-2">
        <LayoutGrid className="size-4 text-primary" aria-hidden="true" />
        <h2 className="font-sans text-sm font-semibold text-foreground">
          {t("market.pluginPanelsTitle")}
        </h2>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {entries.map(({ pluginId, pluginName, panel }) => (
          <PluginPanelCard
            key={`${pluginId}:${panel.id}`}
            pluginId={pluginId}
            pluginName={pluginName}
            panel={panel}
            projectId={resolvedProjectId}
            showSlotBadge
          />
        ))}
      </div>
    </section>
  );
}
