import { useState, type ReactNode } from "react";
import { FolderSync, Package, RefreshCw, ShieldCheck } from "lucide-react";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { ConfigImportPanel } from "./ConfigImportPanel";
import { MarketPluginCard } from "./MarketPluginCard";
import { MarketPluginPanelRenderer } from "./MarketPluginPanelRenderer";

type MarketTab = "plugins" | "skills" | "import";

const MARKET_TABS: ReadonlyArray<{
  readonly id: MarketTab;
  readonly labelKey: MessageKey;
  readonly icon: typeof ShieldCheck;
}> = [
  { id: "plugins", labelKey: "market.tabPlugins", icon: ShieldCheck },
  { id: "skills", labelKey: "market.tabSkillsMcp", icon: Package },
  { id: "import", labelKey: "market.tabImport", icon: FolderSync },
];

function tabClass(active: boolean): string {
  if (active) {
    return "bg-card text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
}

function PluginsTabContent() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const plugins = useSlice((s) => s.plugins);

  if (plugins.length === 0) {
    return (
      <div className="space-y-3 rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
        <ShieldCheck className="mx-auto size-6 text-muted-foreground" />
        <p className="text-xs text-muted-foreground">{t("market.pluginsEmpty")}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void dispatch({ kind: "plugins.refresh" })}
        >
          <RefreshCw className="size-3" />
          <span>{t("workbench.refreshDiff")}</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {plugins.map((plugin) => (
          <MarketPluginCard key={plugin.id} plugin={plugin} />
        ))}
      </div>
      <MarketPluginPanelRenderer plugins={plugins} />
    </div>
  );
}

function SkillsMcpTabContent() {
  const { t } = useI18n();
  const skills = useSlice((s) => s.skills);
  const mcps = useSlice((s) => s.mcpServers);
  const hasAny = skills.length > 0 || mcps.length > 0;

  if (!hasAny) {
    return (
      <div className="rounded-2xl border border-dashed border-border bg-card/60 p-6 text-center">
        <Package className="mx-auto mb-2 size-6 text-muted-foreground" />
        <div className="text-sm font-medium text-foreground">{t("market.emptyTitle")}</div>
        <p className="mt-1 text-xs text-muted-foreground">{t("market.emptyDesc")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {skills.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {skills.map((s) => (
            <div key={s.id} className="rounded-xl border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-sans text-xs font-semibold text-foreground">{s.name}</span>
                <Badge variant="outline">{s.source}</Badge>
              </div>
              {s.desc && (
                <p className="mt-1 line-clamp-2 text-[11.5px] text-muted-foreground">{s.desc}</p>
              )}
            </div>
          ))}
        </div>
      )}
      {mcps.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {mcps.map((m) => (
            <div key={m.id} className="rounded-xl border border-border bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-sans text-xs font-semibold text-foreground">{m.name}</span>
                <Badge variant="outline">{m.source ?? m.sourceType}</Badge>
              </div>
              <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                {m.url ?? m.command ?? m.sourceType}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const TAB_RENDERERS: Record<MarketTab, () => ReactNode> = {
  plugins: () => <PluginsTabContent />,
  skills: () => <SkillsMcpTabContent />,
  import: () => <ConfigImportPanel />,
};

export function MarketSubView() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [activeTab, setActiveTab] = useState<MarketTab>("plugins");

  const selectTab = (tab: MarketTab) => {
    setActiveTab(tab);
    if (tab === "plugins") {
      void dispatch({ kind: "plugins.refresh" });
    }
  };

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div
        data-testid="solir-market-subview"
        className="mx-auto max-w-4xl space-y-5 px-4 py-4 sm:px-6"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-sans text-xl font-semibold text-foreground">{t("market.title")}</h1>
          {activeTab === "plugins" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void dispatch({ kind: "plugins.refresh" })}
            >
              <RefreshCw className="size-3" />
              <span>{t("workbench.refreshDiff")}</span>
            </Button>
          )}
        </div>

        <div
          role="tablist"
          aria-label={t("market.title")}
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-secondary/75 p-1"
        >
          {MARKET_TABS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`solir-market-tab-${item.id}`}
                onClick={() => selectTab(item.id)}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all",
                  tabClass(active)
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span>{t(item.labelKey)}</span>
              </button>
            );
          })}
        </div>

        <div>{TAB_RENDERERS[activeTab]()}</div>
      </div>
    </ScrollArea>
  );
}
