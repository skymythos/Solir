import { useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { hasPredictionRuntime, type SettingsSection } from "@solir/stave";
import { useI18n } from "../../i18n";
import { sectionAvailable } from "../../lib/settingsSections";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { PluginSlotPanels } from "../a2ui/MarketPluginPanelRenderer";
import { ArchiveSettingsSection } from "./ArchiveSettingsSection";
import { AuditTelemetrySettingsSection } from "./AuditTelemetrySettingsSection";
import { ConnectorSettingsSection } from "./ConnectorSettingsSection";
import { HooksSettingsSection } from "./HooksSettingsSection";
import { MaasSettingsSection } from "./maas/MaasSettingsSection";
import {
  AppearanceSettingsSection,
  IsolationSettingsSection,
  P2PSettingsSection,
} from "./general/SettingsGeneralSections";
import { CodeNavigationSettings } from "./CodeNavigationSettings";
import { CoordinationSettings } from "./CoordinationSettings";
import { SettingsSidebarNav } from "./SettingsSidebarNav";

const SECTION_RENDERERS: Record<SettingsSection, () => ReactNode> = {
  maas: () => <MaasSettingsSection />,
  appearance: () => <AppearanceSettingsSection />,
  navigation: () => <CodeNavigationSettings />,
  projects: () => <CoordinationSettings />,
  archive: () => <ArchiveSettingsSection />,
  isolation: () => <IsolationSettingsSection />,
  audit: () => <AuditTelemetrySettingsSection />,
  hooks: () => <HooksSettingsSection />,
  connector: () => <ConnectorSettingsSection />,
  p2p: () => <P2PSettingsSection />,
};

function countArchivedItems(
  projects: readonly WorkspaceProject[],
  sessions: readonly SessionSummary[]
): number {
  let count = 0;
  for (const project of projects) {
    if (project.archived) count += 1;
  }
  for (const session of sessions) {
    if (session.archived) count += 1;
  }
  return count;
}

export function SettingsPage() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const predictions = useSlice(hasPredictionRuntime);
  const desktop = useSlice((s) => s.capabilities.supportsLocalPty);
  const section = useSlice((s) => {
    if (!sectionAvailable(s.settingsSection, desktop)) return "appearance";
    return s.settingsSection;
  });
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const projects = useSlice((s) => s.projects);
  const sessions = useSlice((s) => s.sessions);
  const [searchQuery, setSearchQuery] = useState("");
  const archivedCount = countArchivedItems(projects, sessions);

  const selectSection = (nextSection: SettingsSection) => {
    void dispatch({ kind: "nav.setSettingsSection", section: nextSection });
    if (nextSection === "audit") {
      void dispatch({ kind: "governance.refreshAudit" });
      void dispatch({ kind: "governance.refreshTrustLedger" });
      return;
    }
    if (nextSection === "hooks") {
      void dispatch({ kind: "hooks.refresh", projectId: activeProjectId ?? undefined });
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

        <div className="grid grid-cols-1 gap-8 md:grid-cols-[216px_minmax(0,1fr)]">
          <SettingsSidebarNav
            desktop={desktop}
            predictions={predictions}
            section={section}
            archivedCount={archivedCount}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onSelectSection={selectSection}
          />

          <div className="min-w-0 max-w-3xl space-y-6 pb-14">
            {SECTION_RENDERERS[section]()}
            <PluginSlotPanels slot="settings_card" projectId={activeProjectId} />
          </div>
        </div>
      </div>
    </ScrollArea>
  );
}
