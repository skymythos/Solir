import { Files, Info, MessagesSquare, Search, Settings, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { currentAssignment, type ProjectPane, type ProjectThread } from "@solir/stave";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { groupProjectThreads } from "../../lib/projectThreadGroups";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { useCoordinationRefresh } from "../ui/useProjectRefresh";
import { ProjectContext } from "./ProjectContext";
import { ProjectThreadDetail } from "./ProjectThreadDetail";
import { ThreadLink } from "./ThreadCards";
import { threadListRows, useProjectThreads } from "./useProjectThreads";

const tabs = [
  ["threads", "threads.list", MessagesSquare],
  ["files", "threads.context", Files],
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
          "flex h-11 items-center gap-0.5 pr-2 pl-4",
          !compact && "solir-macos-drag-strip select-none"
        )}
      >
        <h2 className="mr-auto truncate text-sm font-semibold">{t("threads.overview")}</h2>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          data-testid="project-pane-overview"
          aria-pressed={pane === "overview"}
          aria-label={t("threads.project")}
          title={t("threads.project")}
          className="aria-pressed:bg-secondary aria-pressed:text-foreground"
          onClick={() => show("overview")}
        >
          <Info />
        </Button>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t("threads.settings")}
          title={t("threads.settings")}
          onClick={() => void dispatch({ kind: "nav.setSettingsSection", section: "projects" })}
        >
          <Settings />
        </Button>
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
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-1 px-2 pb-2">
        {tabs.map(([id, key, Icon]) => (
          <button
            type="button"
            key={id}
            aria-pressed={pane === id}
            data-testid={`project-pane-${id}`}
            onClick={() => show(id)}
            className="inline-flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[13px] text-muted-foreground hover:bg-secondary aria-pressed:bg-foreground/[0.06] aria-pressed:font-medium aria-pressed:text-foreground"
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{t(key)}</span>
          </button>
        ))}
        {children}
      </div>
    </header>
  );
}

const sections = [
  ["review", "threads.readyForReview"],
  ["waiting", "threads.waitingOnYou"],
  ["working", "threads.working"],
  ["suggested", "threads.suggested"],
  ["idle", "threads.idle"],
  ["resolved", "threads.resolved"],
] as const;

function ThreadGroups({
  rows,
  query,
}: {
  readonly rows: readonly ProjectThread[];
  readonly query: string;
}) {
  const { t } = useI18n();
  if (!rows.length) {
    return (
      <div className="flex flex-col items-center gap-2 px-5 pt-10 text-center text-muted-foreground">
        <MessagesSquare className="size-6 opacity-60" strokeWidth={1.5} />
        <h3 className="text-sm font-medium text-foreground">{t("threads.empty")}</h3>
        <p className="max-w-60 text-[13px] leading-5">{t("threads.hint")}</p>
      </div>
    );
  }
  const grouped = groupProjectThreads(rows, query);
  const shown = sections.filter(([group]) => grouped[group].length);
  if (!shown.length)
    return <p className="p-4 text-center text-sm text-muted-foreground">{t("threads.noMatch")}</p>;
  return shown.map(([group, key]) => (
    <section key={group} className="mb-4">
      <h3 className="mx-2 mb-1 flex items-center gap-2 py-1 text-xs font-medium">
        {t(key)}
        <span className="text-muted-foreground tabular-nums">{grouped[group].length}</span>
      </h3>
      {grouped[group].map((row) => (
        <ThreadLink key={row.id} row={row} compact />
      ))}
    </section>
  ));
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
    <div className={cn("ml-auto flex min-w-0 items-center gap-1", searching && "w-full pt-1")}>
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
  const selected = currentAssignment(rows, view.selectedId);
  const list = view.pane === "threads" && !selected;
  const [query, setQuery] = useState<string>();
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card">
      <PanelHeader pane={view.pane} compact={compact}>
        {list && <ThreadSearch query={query} setQuery={setQuery} hasRows={!!rows.length} />}
      </PanelHeader>
      {view.pane === "threads" && selected && (
        <ProjectThreadDetail key={selected.id} row={selected} compact={compact} />
      )}
      {list && (
        <div
          className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto px-2 pt-3"
          data-testid="project-threads"
        >
          <ThreadGroups rows={threadListRows(rows)} query={query ?? ""} />
        </div>
      )}
      {view.pane === "files" && (
        <ProjectContext onNavigate={onNavigate}>{artifacts}</ProjectContext>
      )}
      {view.pane === "overview" && children}
    </div>
  );
}
