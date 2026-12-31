import type { SettingsSection } from "@solir/stave";
import type { MessageKey } from "../i18n";

export interface SettingsSearchEntry {
  readonly id: string;
  readonly section: SettingsSection;
  readonly titleKey: MessageKey;
  readonly descKey?: MessageKey;
  readonly keywords: readonly string[];
}

export const PROJECT_SEARCH_ENTRIES: readonly SettingsSearchEntry[] = [
  {
    id: "project-instructions",
    section: "projects",
    titleKey: "projectKnowledge.memoryTitle",
    descKey: "projectKnowledge.memorySubtitle",
    keywords: ["goal", "instructions", "memory", "context", "project"],
  },
  {
    id: "project-execution",
    section: "projects",
    titleKey: "coordination.execution",
    descKey: "coordination.search",
    keywords: ["projects", "automatic", "manual", "advanced", "mode", "dispatch"],
  },
  {
    id: "project-limits",
    section: "projects",
    titleKey: "coordination.limits",
    descKey: "coordination.description",
    keywords: ["projects", "threads", "limits", "concurrency", "repairs", "budget", "suggestions"],
  },
  {
    id: "project-inspection",
    section: "projects",
    titleKey: "coordination.inspections",
    descKey: "coordination.inspectHint",
    keywords: ["projects", "restart", "recovery", "resolve", "inspect"],
  },
];

export const SETTINGS_SECTION_LABEL_KEY: Readonly<Record<SettingsSection, MessageKey>> = {
  maas: "settings.tabMaas",
  appearance: "settings.tabAppearance",
  navigation: "codeNav.title",
  projects: "coordination.title",
  archive: "settings.tabArchive",
  isolation: "settings.tabIsolation",
  audit: "settings.tabAudit",
  hooks: "settings.tabHooks",
  connector: "settings.tabConnector",
  p2p: "settings.tabP2P",
};

export function sectionAvailable(section: SettingsSection, desktop: boolean) {
  return desktop || (section !== "navigation" && section !== "projects");
}
