import { BookOpen, Files, FolderOpen, MessagesSquare, Search, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { currentAssignment, type ProjectPane, type ProjectThread } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ProjectThreadDetail, ThreadModel } from "./ProjectThreadDetail";
import { ThreadLink } from "./ThreadCards";
import { SummaryResources, EnvironmentDetails } from "./SummaryActivity";
import { threadListRows, useProjectThreads } from "./useProjectThreads";

const tabs = [
  ["threads", "threads.list", MessagesSquare],
  ["files", "tabs.files", Files],
  ["overview", "threads.project", BookOpen],
] as const;

function PanelHeader({
  pane,
  compact,
}: {
  readonly pane: ProjectPane;
  readonly compact?: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  let dragRegion: "deep" | undefined;
  let headerClass = "flex min-h-11 shrink-0 items-center gap-1 border-b border-border/60 px-2";
  if (!compact) {
    dragRegion = "deep";
    headerClass =
      "solir-macos-drag-strip flex min-h-11 shrink-0 select-none items-center gap-1 border-b border-border/60 px-2";
  }
  return (
    <header data-tauri-drag-region={dragRegion} className={headerClass}>
      {tabs.map(([id, key, Icon]) => (
        <button
          type="button"
          key={id}
          aria-pressed={pane === id}
          data-testid={`project-pane-${id}`}
          onClick={() => void dispatch({ kind: "project.threads", pane: id, viewKey })}
          className="inline-flex h-7 min-w-0 cursor-pointer items-center gap-1 rounded-lg px-2 text-[13px] text-muted-foreground hover:bg-secondary aria-pressed:bg-foreground/[0.06] aria-pressed:font-medium aria-pressed:text-foreground"
        >
          <Icon className="size-3.5 shrink-0" />
          <span className="truncate">{t(key)}</span>
        </button>
      ))}
      <button
        type="button"
        className="ml-auto grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-secondary hover:text-foreground"
        onClick={() => void dispatch({ kind: "ui.toggleSummary", open: false })}
        aria-label={t("common.close")}
      >
        <X className="size-4" />
      </button>
    </header>
  );
}

function ThreadGroup({
  title,
  rows,
}: {
  readonly title: string;
  readonly rows: readonly ProjectThread[];
}) {
  if (!rows.length) return null;
  return (
    <section className="mb-4">
      <h3 className="mx-1 mb-1 flex items-center gap-2 rounded-md bg-foreground/[0.035] px-2 py-1 text-xs font-medium">
        {title}
        <span className="text-muted-foreground tabular-nums">{rows.length}</span>
      </h3>
      {rows.map((row) => (
        <ThreadLink key={row.id} row={row} compact />
      ))}
    </section>
  );
}

function ThreadList({ rows }: { readonly rows: readonly ProjectThread[] }) {
  const { t } = useI18n();
  const project = useSlice((s) => s.projects.find((p) => p.id === s.activeProjectId));
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(false);
  const value = query.trim().toLocaleLowerCase();
  const shown = rows.filter((r) =>
    [r.title, r.suggestion?.prompt, r.activity?.summary]
      .join(" ")
      .toLocaleLowerCase()
      .includes(value)
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="project-threads">
      <div className="flex h-14 shrink-0 items-center justify-between gap-3 px-4">
        {!search && <h2 className="truncate text-base font-semibold">{project?.name}</h2>}
        {search && (
          <input
            type="search"
            className="h-8 min-w-0 flex-1 rounded-md border border-border px-2 text-sm"
            aria-label={t("threads.find")}
            placeholder={t("threads.find")}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        )}
        <button
          type="button"
          aria-label={t("threads.find")}
          aria-expanded={search}
          className="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground hover:bg-secondary"
          onClick={() => {
            setSearch(!search);
            setQuery("");
          }}
        >
          {search && <X className="size-4" />}
          {!search && <Search className="size-4" />}
        </button>
      </div>
      <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto px-2">
        {!rows.length && (
          <div className="flex flex-col items-center gap-2 px-5 pt-10 text-center text-muted-foreground">
            <MessagesSquare className="size-6 opacity-60" strokeWidth={1.5} />
            <h3 className="text-sm font-medium text-foreground">{t("threads.empty")}</h3>
            <p className="max-w-60 text-[13px] leading-5">{t("threads.hint")}</p>
          </div>
        )}
        {!!rows.length && !shown.length && (
          <p className="p-4 text-center text-sm text-muted-foreground">{t("threads.noMatch")}</p>
        )}
        <ThreadGroup
          title={t("threads.waiting")}
          rows={shown.filter((r) => r.status === "waiting_approval")}
        />
        <ThreadGroup
          title={t("threads.running")}
          rows={shown.filter((r) => r.status === "running")}
        />
        <ThreadGroup
          title={t("threads.pending")}
          rows={shown.filter((r) => r.status === "pending")}
        />
        <ThreadGroup
          title={t("threads.recent")}
          rows={shown.filter((r) => !["pending", "waiting_approval", "running"].includes(r.status))}
        />
      </div>
      <div className="border-t border-border/60 p-3">
        <ThreadModel />
      </div>
    </div>
  );
}

function ThreadFiles({ onNavigate }: { readonly onNavigate: () => void }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const open = () => {
    void dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    onNavigate();
  };
  return (
    <div className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto">
      <div className="p-3">
        <Button type="button" size="sm" variant="outline" onClick={open}>
          <FolderOpen />
          {t("threads.files")}
        </Button>
      </div>
      <SummaryResources group="outputs" close={onNavigate} />
      <SummaryResources group="sources" close={onNavigate} />
      <EnvironmentDetails />
    </div>
  );
}

export function ProjectThreadPanel({
  onNavigate,
  compact = false,
  children,
}: {
  readonly onNavigate: () => void;
  readonly compact?: boolean;
  readonly children: ReactNode;
}) {
  const view = useSlice((s) => s.projectThreads);
  const rows = useProjectThreads();
  const selected = currentAssignment(rows, view.selectedId);
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-card">
      <PanelHeader pane={view.pane} compact={compact} />
      {view.pane === "threads" && selected && (
        <ProjectThreadDetail key={selected.id} row={selected} compact={compact} />
      )}
      {view.pane === "threads" && !selected && <ThreadList rows={threadListRows(rows)} />}
      {view.pane === "files" && <ThreadFiles onNavigate={onNavigate} />}
      {view.pane === "overview" && children}
    </div>
  );
}
