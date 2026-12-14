import type { ReactNode } from "react";
import {
  Archive,
  ArrowLeft,
  Cloud,
  Cpu,
  FileCheck2,
  Palette,
  Radio,
  ShieldCheck,
  Webhook,
} from "lucide-react";
import type { SettingsSection } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { PluginSlotPanels } from "../workspace/MarketPluginPanelRenderer";
import { ArchiveSettingsSection } from "./ArchiveSettingsSection";
import { AuditTelemetrySettingsSection } from "./AuditTelemetrySettingsSection";
import { ConnectorSettingsSection } from "./ConnectorSettingsSection";
import { HooksSettingsSection } from "./HooksSettingsSection";
import { MaasSettingsSection } from "./MaasSettingsSection";
import {
  AppearanceSettingsSection,
  IsolationSettingsSection,
  P2PSettingsSection,
} from "./SettingsGeneralSections";

const NAV_ITEMS: ReadonlyArray<{
  readonly id: SettingsSection;
  readonly key: MessageKey;
  readonly icon: typeof Cpu;
}> = [
  { id: "maas", key: "settings.tabMaas", icon: Cpu },
  { id: "appearance", key: "settings.tabAppearance", icon: Palette },
  { id: "archive", key: "settings.tabArchive", icon: Archive },
  { id: "isolation", key: "settings.tabIsolation", icon: ShieldCheck },
  { id: "audit", key: "settings.tabAudit", icon: FileCheck2 },
  { id: "hooks", key: "settings.tabHooks", icon: Webhook },
  { id: "connector", key: "settings.tabConnector", icon: Cloud },
  { id: "p2p", key: "settings.tabP2P", icon: Radio },
];

const SECTION_RENDERERS: Record<SettingsSection, () => ReactNode> = {
  maas: () => <MaasSettingsSection />,
  appearance: () => <AppearanceSettingsSection />,
  archive: () => <ArchiveSettingsSection />,
  isolation: () => <IsolationSettingsSection />,
  audit: () => <AuditTelemetrySettingsSection />,
  hooks: () => <HooksSettingsSection />,
  connector: () => <ConnectorSettingsSection />,
  p2p: () => <P2PSettingsSection />,
};

function navItemClass(active: boolean): string {
  if (active) {
    return "bg-foreground/[0.08] font-medium text-foreground";
  }
  return "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground";
}

export function SettingsPage() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const section = useSlice((s) => s.settingsSection);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const archivedCount = useSlice(
    (s) => s.projects.filter((p) => p.archived).length + s.sessions.filter((x) => x.archived).length
  );

  const selectSection = (nextSection: SettingsSection) => {
    void dispatch({ kind: "nav.setSettingsSection", section: nextSection });
    if (nextSection === "audit") {
      void dispatch({ kind: "governance.refreshAudit" });
      void dispatch({ kind: "governance.refreshTrustLedger" });
      return;
    }
    if (nextSection === "hooks") {
      void dispatch({ kind: "hooks.refresh", projectId: activeProjectId ?? undefined });
      return;
    }
    if (nextSection === "connector") {
      void dispatch({ kind: "im.channelsList" });
    }
  };

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className="mx-auto max-w-5xl space-y-6 px-6 py-5 sm:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-1">
          <div className="space-y-1">
            <h1 className="font-sans text-[20px] font-semibold tracking-[-0.02em] text-foreground">
              {t("settings.title")}
            </h1>
            <p className="text-[13px] text-muted-foreground">{t("settings.subtitle")}</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void dispatch({ kind: "nav.setTab", tab: "chat" })}
          >
            <ArrowLeft className="mr-1.5 size-3.5" />
            {t("settings.backToChat")}
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-8 md:grid-cols-[196px_minmax(0,1fr)]">
          <nav
            aria-label={t("settings.title")}
            className="flex flex-row gap-0.5 overflow-x-auto md:sticky md:top-5 md:flex-col md:self-start"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSection(item.id)}
                  className={cn(
                    "inline-flex h-9 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left text-[13px] transition-[background-color,color] duration-150",
                    navItemClass(active)
                  )}
                >
                  <Icon className="size-4 shrink-0 opacity-75" strokeWidth={1.7} />
                  <span className="flex-1">{t(item.key)}</span>
                  {item.id === "archive" && archivedCount > 0 && (
                    <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                      {archivedCount}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          <div className="min-w-0 max-w-3xl space-y-6 pb-14">
            {SECTION_RENDERERS[section]()}
            <PluginSlotPanels slot="settings_card" projectId={activeProjectId} />
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
