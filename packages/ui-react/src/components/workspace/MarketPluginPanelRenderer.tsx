import { LayoutGrid } from "lucide-react";
import type { PluginEntryItem, PluginPanelItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Badge } from "../ui/badge";
import { PluginBrandIcon } from "./PluginBrandIcon";

interface ActivePluginPanelEntry {
  readonly pluginId: string;
  readonly pluginName: string;
  readonly panel: PluginPanelItem;
}

function collectActivePanels(
  plugins: readonly PluginEntryItem[]
): readonly ActivePluginPanelEntry[] {
  return plugins
    .filter((plugin) => plugin.installed && plugin.enabled && plugin.panels.length > 0)
    .flatMap((plugin) =>
      plugin.panels.map((panel) => ({
        pluginId: plugin.id,
        pluginName: plugin.name,
        panel,
      }))
    );
}

export function MarketPluginPanelRenderer({
  plugins,
}: {
  readonly plugins: readonly PluginEntryItem[];
}) {
  const { t } = useI18n();
  const entries = collectActivePanels(plugins);

  if (entries.length === 0) {
    return null;
  }

  return (
    <section data-testid="solir-plugin-panels-section" className="space-y-3">
      <div className="flex items-center gap-2">
        <LayoutGrid className="size-4 text-primary" />
        <h2 className="font-sans text-sm font-semibold text-foreground">
          {t("market.pluginPanelsTitle")}
        </h2>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {entries.map(({ pluginId, pluginName, panel }) => (
          <div
            key={`${pluginId}:${panel.id}`}
            data-testid={`solir-plugin-panel-${pluginId}-${panel.id}`}
            className="space-y-2 rounded-xl border border-border bg-card p-3.5"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <PluginBrandIcon pluginId={pluginId} size="sm" />
                <div className="min-w-0 space-y-0.5">
                  <div className="font-sans text-xs font-semibold text-foreground">
                    {panel.title}
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">{pluginName}</div>
                </div>
              </div>
              <Badge variant="outline">{panel.slot}</Badge>
            </div>

            {panel.summary && (
              <p className="text-xs leading-relaxed text-muted-foreground">{panel.summary}</p>
            )}

            {panel.actions.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {panel.actions.map((action) => (
                  <Badge key={action} variant="secondary">
                    {action}
                  </Badge>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
