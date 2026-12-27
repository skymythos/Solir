import { useState, type ReactNode } from "react";
import { FolderSync, Package, RefreshCw, ShieldCheck } from "lucide-react";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { ConfigImportPanel } from "./ConfigImportPanel";
import { MarketPluginCard } from "./MarketPluginCard";
import { MarketPluginPanelRenderer } from "../a2ui/MarketPluginPanelRenderer";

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
    return "bg-card font-medium text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
}

function PluginsTabContent() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const plugins = useSlice((s) => s.plugins);

  if (plugins.length === 0) {
    return (
      <div className="space-y-3 rounded-2xl border border-border/75 bg-card/85 px-6 py-8 text-center">
        <p className="text-xs text-muted-foreground">{t("market.pluginsEmpty")}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => void dispatch({ kind: "plugins.refresh" })}
        >
          <RefreshCw className="size-3" />
          <span>{t("hooks.reload")}</span>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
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
      <div className="rounded-2xl border border-border/75 bg-card/85 px-6 py-8 text-center">
        <div className="text-[13px] font-medium text-foreground">{t("market.emptyTitle")}</div>
        <p className="mt-1 text-xs text-muted-foreground">{t("market.emptyDesc")}</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {skills.length > 0 && (
        <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
          {skills.map((s) => (
            <div key={s.id} className="space-y-0.5 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-sans text-[13px] font-medium text-foreground">
                  {s.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{s.source}</span>
              </div>
              {s.desc && <p className="m-0 line-clamp-2 text-xs text-muted-foreground">{s.desc}</p>}
            </div>
          ))}
        </div>
      )}
      {mcps.length > 0 && (
        <div className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/75 bg-card/85">
          {mcps.map((m) => (
            <div key={m.id} className="space-y-0.5 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate font-sans text-[13px] font-medium text-foreground">
                  {m.name}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {m.source ?? m.sourceType}
                </span>
              </div>
              <p className="m-0 truncate font-mono text-xs text-muted-foreground">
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
        className="mx-auto max-w-4xl space-y-6 px-6 py-5 sm:px-8"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-sans text-[20px] font-semibold tracking-[-0.02em] text-foreground">
            {t("market.title")}
          </h1>
          {activeTab === "plugins" && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void dispatch({ kind: "plugins.refresh" })}
            >
              <RefreshCw className="size-3" />
              <span>{t("hooks.reload")}</span>
            </Button>
          )}
        </div>

        <div
          role="tablist"
          aria-label={t("market.title")}
          className="inline-flex flex-wrap items-center gap-0.5 rounded-full bg-foreground/[0.055] p-1"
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
                  "inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1 text-[12.5px] leading-5 transition-[background-color,color,box-shadow] duration-150",
                  tabClass(active)
                )}
              >
                <Icon className="size-3.5 shrink-0 opacity-80" />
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
