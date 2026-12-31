import type { SessionSummary, WorkspaceProject } from "@solir/protocol";
import { threadListRows, useProjectThreads } from "../ui/useProjectActivity";
import { ChevronDown, CirclePause, ListChecks, LoaderCircle } from "lucide-react";
import { visibleProjectThreadId, type ProjectThread } from "@solir/stave";
import { useSlice } from "../../primitives/StaveContext";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { moveSidebarFocus } from "./useSidebarGroups";
import { projectThreadGroup } from "../../lib/projectThreadGroups";

export function useActivity(
  proj: WorkspaceProject,
  sessions: readonly SessionSummary[],
  matches: readonly SessionSummary[],
  query: string
) {
  const children = threadListRows(useProjectThreads(proj, sessions)).filter((row) => row.child);
  const ids = new Set(children.map((row) => row.child?.id));
  const matching = new Set(matches.map((session) => session.id));
  const rows = children.filter((row) => !query || matching.has(row.child?.id ?? ""));
  const threads = matches.filter((s) => !ids.has(s.id) && (query || !s.parentSessionId));
  return { ids, rows, threads, children };
}

export interface ProjectActivityProps {
  readonly rows: readonly ProjectThread[];
  readonly open: (id: string) => void;
}

interface Controls extends ProjectActivityProps {
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly projectName: string;
  readonly hasSessions: boolean;
}

function ActivityCount({ rows, open }: ProjectActivityProps) {
  const { t } = useI18n();
  if (!rows.length) return null;
  const running = rows.filter((row) => row.status === "running").length;
  const waiting = rows.some((row) => projectThreadGroup(row.status) === "waiting");
  const label = [
    t("threads.overview"),
    t("threads.workingCount", { count: running }),
    waiting && t("threads.waitingOnYou"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <button
      type="button"
      data-testid="sidebar-activity"
      onClick={() => open("")}
      aria-label={label}
      title={label}
      className="inline-flex h-6 min-w-6 shrink-0 cursor-pointer items-center justify-end gap-1.5 rounded-md px-1 text-[13px] font-normal tabular-nums text-muted-foreground hover:bg-foreground/[0.055] hover:text-foreground"
    >
      {waiting && (
        <span
          data-testid="sidebar-attention"
          aria-hidden="true"
          className="size-1.5 rounded-full bg-[#b67b41] dark:bg-[#c49a6b]"
        />
      )}
      {running > 0 && <span data-testid="sidebar-running">{running}</span>}
      {!waiting && !running && (
        <ListChecks
          strokeWidth={1.55}
          className="size-3.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
        />
      )}
    </button>
  );
}

export function ActivityControls({
  rows,
  open,
  expanded,
  toggle,
  projectName,
  hasSessions,
}: Controls) {
  const { t } = useI18n();
  if (!rows.length && !hasSessions) return null;
  let name = t("threads.expandProject", { name: projectName });
  if (expanded) name = t("threads.collapseProject", { name: projectName });
  return (
    <>
      <ActivityCount rows={rows} open={open} />
      <button
        type="button"
        onClick={toggle}
        aria-label={name}
        aria-expanded={expanded}
        data-testid="sidebar-expand"
        className="grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-foreground/[0.06]"
      >
        <ChevronDown
          strokeWidth={1.65}
          className={cn("size-3.5 motion-safe:transition-transform", !expanded && "-rotate-90")}
        />
      </button>
    </>
  );
}

export function ProjectActivity({ rows, open }: ProjectActivityProps) {
  const selected = useSlice(visibleProjectThreadId);
  const { t } = useI18n();
  if (!rows.length) return null;
  return (
    <div className="mt-0.5 mb-2 grid gap-px pl-[18px]">
      {rows.map((row) => {
        const id = row.child?.id || row.id;
        return (
          <button
            type="button"
            key={id}
            data-testid={"sidebar-task-" + id}
            data-sidebar-row="thread"
            data-session-id={id}
            aria-pressed={selected === id}
            title={t("threads.openDetails", { title: row.title })}
            className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] text-foreground/80 hover:bg-foreground/[0.04] aria-pressed:bg-foreground/[0.065] aria-pressed:font-medium aria-pressed:text-foreground"
            onKeyDown={moveSidebarFocus}
            onClick={() => open(id)}
          >
            <span className="grid size-3.5 shrink-0 place-items-center">
              <WorkerState status={row.status} />
            </span>
            <span className="truncate">{row.title}</span>
          </button>
        );
      })}
    </div>
  );
}

function WorkerState({ status }: { readonly status: ProjectThread["status"] }) {
  const { t } = useI18n();
  if (status === "running")
    return (
      <LoaderCircle
        aria-label={t("threads.running")}
        strokeWidth={2.1}
        className="size-3.5 text-muted-foreground motion-safe:animate-spin"
      />
    );
  if (projectThreadGroup(status) === "waiting")
    return (
      <CirclePause
        aria-label={t("threads.waitingOnYou")}
        strokeWidth={1.6}
        className="size-3.5 text-foreground/75"
      />
    );
  return (
    <span
      className="size-1.5 rounded-full border border-foreground/35"
      aria-label={t("threads.idle")}
    />
  );
}
