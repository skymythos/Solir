import { BookOpen, Columns3, GitFork, Layers, ListFilter, Package, Search } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Input } from "../ui/primitives";
import type { ProjectOverviewSection, ProjectOverviewViewMode } from "../../lib/projectSessions";
import { FILTER_LABEL_KEYS } from "../ui/ThreadStatusBadge";
import {
  THREAD_FILTER_ORDER,
  type ThreadFilterCategory,
  type ThreadFilterCounts,
} from "../../lib/threadOverviewModel";

function overviewSectionTabClass(active: boolean): string {
  if (active) {
    return "bg-background text-foreground shadow-xs";
  }
  return "text-muted-foreground hover:text-foreground";
}

function filterChipClass(active: boolean): string {
  if (active) {
    return "border-primary/40 bg-primary/10 text-primary font-semibold";
  }
  return "border-transparent bg-secondary/50 text-muted-foreground hover:bg-secondary hover:text-foreground";
}

export function OverviewSectionTabList({
  activeSection,
  threadCount,
  artifactCount,
  onSelect,
}: {
  readonly activeSection: ProjectOverviewSection;
  readonly threadCount: number;
  readonly artifactCount: number;
  readonly onSelect: (section: ProjectOverviewSection) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="tablist"
      aria-label={t("projectTabs.tasksOverview")}
      className="inline-flex items-center gap-1 rounded-xl border border-border/70 bg-secondary/50 p-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "threads"}
        onClick={() => onSelect("threads")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "threads")
        )}
      >
        <Layers className="size-3.5" />
        <span>
          {t("projectKnowledge.tabThreads")} ({threadCount})
        </span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "memory"}
        onClick={() => onSelect("memory")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "memory")
        )}
      >
        <BookOpen className="size-3.5" />
        <span>{t("projectKnowledge.tabMemory")}</span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "artifacts"}
        onClick={() => onSelect("artifacts")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "artifacts")
        )}
      >
        <Package className="size-3.5" />
        <span>
          {t("projectKnowledge.tabArtifacts")} ({artifactCount})
        </span>
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={activeSection === "dag"}
        onClick={() => onSelect("dag")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(activeSection === "dag")
        )}
      >
        <GitFork className="size-3.5" />
        <span>{t("orch.tabDag")}</span>
      </button>
    </div>
  );
}

export function ViewModeSwitch({
  viewMode,
  onChange,
}: {
  readonly viewMode: ProjectOverviewViewMode;
  readonly onChange: (mode: ProjectOverviewViewMode) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="inline-flex items-center gap-1 rounded-xl border border-border/70 bg-secondary/50 p-1">
      <button
        type="button"
        onClick={() => onChange("kanban")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(viewMode === "kanban")
        )}
      >
        <Columns3 className="size-3.5" />
        <span>{t("projectOverview.viewKanban")}</span>
      </button>
      <button
        type="button"
        onClick={() => onChange("grouped")}
        className={cn(
          "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors",
          overviewSectionTabClass(viewMode === "grouped")
        )}
      >
        <ListFilter className="size-3.5" />
        <span>{t("projectOverview.viewGrouped")}</span>
      </button>
    </div>
  );
}

export function ThreadFilterBar({
  activeFilter,
  counts,
  searchQuery,
  onSelectFilter,
  onSearchChange,
}: {
  readonly activeFilter: ThreadFilterCategory;
  readonly counts: ThreadFilterCounts;
  readonly searchQuery: string;
  readonly onSelectFilter: (filter: ThreadFilterCategory) => void;
  readonly onSearchChange: (q: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border/70 bg-card/45 px-5 py-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        {THREAD_FILTER_ORDER.map((key) => (
          <button
            key={key}
            type="button"
            data-testid={`solir-filter-chip-${key}`}
            onClick={() => onSelectFilter(key)}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors",
              filterChipClass(activeFilter === key)
            )}
          >
            <span>{t(FILTER_LABEL_KEYS[key])}</span>
            <span className="font-mono text-[10.5px] opacity-80">{counts[key]}</span>
          </button>
        ))}
      </div>

      <div className="flex items-center gap-3">
        <div className="relative w-56">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder={t("projectOverview.searchPlaceholder")}
            className="h-7 bg-background/80 pl-8 text-xs"
          />
        </div>
        <span className="hidden text-[11px] text-muted-foreground lg:inline">
          {t("projectOverview.inspectHint")}
        </span>
      </div>
    </div>
  );
}
