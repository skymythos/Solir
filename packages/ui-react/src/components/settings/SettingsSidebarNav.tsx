import {
  Archive,
  Cloud,
  Cpu,
  CodeXml,
  FileCheck2,
  FolderKanban,
  Palette,
  Radio,
  Search,
  ShieldCheck,
  Webhook,
  X,
} from "lucide-react";
import type { SettingsSection } from "@solir/stave";
import { useI18n, type MessageKey } from "../../i18n";
import { cn } from "../../lib/utils";
import { Input } from "../ui/primitives";
import { sectionAvailable } from "../../lib/settingsSections";
import {
  filterSettingsIndex,
  SETTINGS_SECTION_LABEL_KEY,
  type SettingsSearchEntry,
} from "../../lib/settingsSearchIndex";

const maximumMatches = 8;

const SETTINGS_NAV_ITEMS: ReadonlyArray<{
  readonly id: SettingsSection;
  readonly key: MessageKey;
  readonly icon: typeof Cpu;
}> = [
  { id: "maas", key: "settings.tabMaas", icon: Cpu },
  { id: "appearance", key: "settings.tabAppearance", icon: Palette },
  { id: "projects", key: "coordination.title", icon: FolderKanban },
  { id: "navigation", key: "codeNav.title", icon: CodeXml },
  { id: "archive", key: "settings.tabArchive", icon: Archive },
  { id: "isolation", key: "settings.tabIsolation", icon: ShieldCheck },
  { id: "audit", key: "settings.tabAudit", icon: FileCheck2 },
  { id: "hooks", key: "settings.tabHooks", icon: Webhook },
  { id: "connector", key: "settings.tabConnector", icon: Cloud },
  { id: "p2p", key: "settings.tabP2P", icon: Radio },
];

function navItemClass(active: boolean): string {
  if (active) {
    return "bg-foreground/[0.08] font-medium text-foreground";
  }
  return "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground";
}

function resolveVisibleNavItems(hasSearch: boolean, matchedSections: ReadonlySet<SettingsSection>) {
  if (!hasSearch) return SETTINGS_NAV_ITEMS;
  return SETTINGS_NAV_ITEMS.filter((item) => matchedSections.has(item.id));
}

function SettingsSearchMatches({
  matches,
  activeSection,
  onSelectSection,
}: {
  readonly matches: readonly SettingsSearchEntry[];
  readonly activeSection: SettingsSection;
  readonly onSelectSection: (section: SettingsSection) => void;
}) {
  const { t } = useI18n();
  if (matches.length === 0) {
    return (
      <p
        data-testid="solir-settings-search-empty"
        className="rounded-xl border border-border/60 bg-card/70 px-3 py-2 text-xs text-muted-foreground"
      >
        {t("settings.searchEmpty")}
      </p>
    );
  }
  return (
    <div
      data-testid="solir-settings-search-results"
      className="space-y-1 rounded-xl border border-border/70 bg-card/75 p-2"
    >
      <div className="px-1.5 text-[10.5px] font-medium uppercase tracking-wide text-muted-foreground">
        {t("settings.searchResultsLabel")}
      </div>
      <div className="space-y-0.5">
        {matches.slice(0, maximumMatches).map((entry) => (
          <button
            key={entry.id}
            type="button"
            data-testid={`solir-settings-search-hit-${entry.id}`}
            onClick={() => onSelectSection(entry.section)}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
              navItemClass(activeSection === entry.section)
            )}
          >
            <span className="min-w-0 truncate font-medium">{t(entry.titleKey)}</span>
            <span className="shrink-0 rounded bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {t(SETTINGS_SECTION_LABEL_KEY[entry.section])}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function SettingsSidebarNav(props: {
  readonly section: SettingsSection;
  readonly desktop: boolean;
  readonly predictions?: boolean;
  readonly archivedCount: number;
  readonly searchQuery: string;
  readonly onSearchChange: (next: string) => void;
  readonly onSelectSection: (next: SettingsSection) => void;
}) {
  const { t } = useI18n();
  const hasSearch = props.searchQuery.trim().length > 0;
  const available = (section: SettingsSection) => sectionAvailable(section, props.desktop);
  const searchMatches = filterSettingsIndex(props.searchQuery, t).filter(
    (entry) =>
      available(entry.section) && (entry.id !== "appearance-predictions" || props.predictions)
  );
  const matchedSections = new Set(searchMatches.map((entry) => entry.section));
  const visibleNavItems = resolveVisibleNavItems(hasSearch, matchedSections).filter((item) =>
    available(item.id)
  );

  return (
    <div className="space-y-2.5 md:sticky md:top-5 md:self-start">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          data-testid="solir-settings-search-input"
          aria-label={t("settings.searchAria")}
          value={props.searchQuery}
          onChange={(e) => props.onSearchChange(e.target.value)}
          placeholder={t("settings.searchPlaceholder")}
          className="h-8 pl-8 pr-7 text-xs"
        />
        {hasSearch && (
          <button
            type="button"
            aria-label={t("settings.searchClearAria")}
            onClick={() => props.onSearchChange("")}
            className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        )}
      </div>

      {hasSearch && (
        <SettingsSearchMatches
          matches={searchMatches}
          activeSection={props.section}
          onSelectSection={props.onSelectSection}
        />
      )}

      <nav
        aria-label={t("settings.title")}
        className="flex flex-row gap-0.5 overflow-x-auto md:flex-col"
      >
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const active = props.section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => props.onSelectSection(item.id)}
              className={cn(
                "inline-flex h-9 shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left text-[13px] transition-[background-color,color] duration-150",
                navItemClass(active)
              )}
            >
              <Icon className="size-4 shrink-0 opacity-75" strokeWidth={1.7} />
              <span className="flex-1">{t(item.key)}</span>
              {item.id === "archive" && props.archivedCount > 0 && (
                <span className="rounded-full bg-foreground/[0.08] px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                  {props.archivedCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </div>
  );
}
