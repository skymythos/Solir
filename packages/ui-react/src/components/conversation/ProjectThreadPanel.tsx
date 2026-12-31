import { OverviewIntro } from "./OverviewIntro";
import { BookOpen, Info, MessagesSquare, Search, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { currentAssignment, type ProjectThread, type ProjectPane } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { useCoordinationRefresh } from "../ui/useProjectRefresh";
import { ProjectScheduled, ScheduledTab } from "./ProjectScheduled";
import { ProjectContext } from "./ProjectContext";
import { ProjectThreadDetail } from "./ProjectThreadDetail";
import { ThreadGroups, threadKey } from "./ThreadGroups";
import { threadListRows, useProjectThreads } from "../ui/useProjectActivity";

const tabs = [
  ["threads", "threads.list", MessagesSquare],
  ["files", "threads.context", BookOpen],
] as const;

function PanelHeader({
  pane,
  compact,
  children,
}: {
  readonly pane: ProjectPane;
  readonly compact: boolean;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  let dragRegion: "deep" | undefined;
  if (!compact) dragRegion = "deep";
  const monitor = useCoordinationRefresh(pane === "threads");
  const show = (next: ProjectPane) =>
    void dispatch({ kind: "project.threads", pane: next, viewKey });
  return (
    <header ref={monitor} className="shrink-0 border-b border-border/60">
      <div
        data-tauri-drag-region={dragRegion}
        className={cn(
          "flex min-h-11 min-w-0 items-center gap-1 px-2",
          !compact && "solir-macos-drag-strip select-none"
        )}
      >
        {tabs.map(([id, key, Icon]) => (
          <button
            type="button"
            key={id}
            aria-pressed={pane === id}
            data-testid={`project-pane-${id}`}
            aria-label={t(key)}
            title={t(key)}
            onClick={() => show(id)}
            className="inline-flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted-foreground hover:bg-secondary aria-pressed:bg-foreground/[0.06] aria-pressed:font-medium aria-pressed:text-foreground"
          >
            <Icon strokeWidth={1.65} className="size-[15px] shrink-0" />
            <span className="truncate">{t(key)}</span>
          </button>
        ))}
        <ScheduledTab active={pane === "scheduled"} open={() => show("scheduled")} />
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          data-testid="project-pane-overview"
          aria-pressed={pane === "overview"}
          aria-label={t("threads.project")}
          title={t("threads.project")}
          onClick={() => show("overview")}
        >
          <Info />
        </Button>
        <div className="ml-auto min-w-0">{children}</div>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          onClick={() => void dispatch({ kind: "ui.toggleSummary", open: false })}
          aria-label={t("common.close")}
        >
          <X />
        </Button>
      </div>
    </header>
  );
}

function focusSearch(node: HTMLInputElement | null) {
  node?.focus({ preventScroll: true });
}

function ThreadSearch({
  query,
  setQuery,
  hasRows,
}: {
  readonly query: string | undefined;
  readonly setQuery: (value: string | undefined) => void;
  readonly hasRows: boolean;
}) {
  const { t } = useI18n();
  const toggle = useRef<HTMLButtonElement>(null);
  const searching = query !== undefined;
  if (!hasRows && !searching) return null;
  return (
    <div className="flex min-w-0 items-center gap-1">
      {searching && (
        <input
          ref={focusSearch}
          type="search"
          className="h-7 min-w-0 flex-1 rounded-md border border-border px-2 text-sm"
          aria-label={t("threads.find")}
          placeholder={t("threads.find")}
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            setQuery(undefined);
            toggle.current?.focus();
          }}
        />
      )}
      <Button
        ref={toggle}
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={t("threads.find")}
        aria-expanded={searching}
        className="shrink-0"
        onClick={() => {
          if (searching) return setQuery(undefined);
          setQuery("");
        }}
      >
        {searching && <X />}
        {!searching && <Search />}
      </Button>
    </div>
  );
}

function visibleDetail(pane: ProjectPane, rows: readonly ProjectThread[], id: string) {
  if (pane === "threads") return currentAssignment(rows, id);
}

export function ProjectThreadPanel({
  onNavigate,
  artifacts,
  compact = false,
  children,
}: {
  readonly onNavigate: () => void;
  readonly compact?: boolean;
  readonly artifacts: ReactNode;
  readonly children: ReactNode;
}) {
  const view = useSlice((s) => s.projectThreads);
  const rows = useProjectThreads();
  const selected = visibleDetail(view.pane, rows, view.selectedId);
  const list = view.pane === "threads" && !selected;
  const [query, setQuery] = useState<string>();
  const distinct = threadListRows(rows);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card">
      <PanelHeader pane={view.pane} compact={compact}>
        {list && <ThreadSearch query={query} setQuery={setQuery} hasRows={!!rows.length} />}
      </PanelHeader>
      {selected && (
        <ProjectThreadDetail key={threadKey(selected)} row={selected} compact={compact} />
      )}
      {view.pane === "threads" && (
        <div
          hidden={!list}
          className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto px-2 pt-3"
          data-testid="project-threads"
        >
          <OverviewIntro rows={distinct} />
          <ThreadGroups rows={distinct} query={query ?? ""} />
        </div>
      )}
      {view.pane === "files" && (
        <ProjectContext onNavigate={onNavigate}>{artifacts}</ProjectContext>
      )}
      {view.pane === "scheduled" && <ProjectScheduled />}
      {view.pane === "overview" && children}
    </div>
  );
}
