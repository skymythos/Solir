import { withDecisions, workerRun } from "../portal/workerTasks";
import { openTurn } from "../../lib/turnTab";
import { receiptWorkspace } from "../WorkspaceReceipt";
import { TaskMeter, rank, compactCells } from "./TaskMeter";
import { useState, useSyncExternalStore, useCallback } from "react";
import {
  ShieldCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Workflow,
  CircleX,
  Loader2,
} from "lucide-react";
import type { SubagentActivityItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";

import { SUBAGENT_STATUS_META } from "./SubagentInspectorSections";

function TaskResult({
  item,
  waiting,
}: {
  readonly item: SubagentActivityItem;
  readonly waiting: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const graph = useStaveGraph();
  const sessionId = item.childSessionId;
  async function inspect() {
    const state = graph.getState();
    if (state.activeSessionId !== item.parentSessionId) return;
    const child = state.sessions.find((row) => row.id === sessionId);
    if (!child || child.parentSessionId !== item.parentSessionId) return;
    if (child.workspaceId) {
      const id = workerRun(item);
      if (!id || id !== child.latestRun?.runId || !receiptWorkspace(state, child)) return;
      return openTurn(dispatch, t, { sessionId, id });
    }
    await dispatch({ kind: "session.select", sessionId });
    if (graph.getState().activeSessionId !== sessionId) return;
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
  }
  if (!waiting && item.status === "completed" && item.changedFiles?.length)
    return (
      <button
        type="button"
        data-testid={"diff-" + item.id}
        onClick={() => void inspect()}
        className="flex cursor-pointer items-center justify-end gap-1.5 text-xs text-emerald-600 hover:underline dark:text-emerald-400"
      >
        <CheckCircle2 className="size-3.5 text-emerald-600" />
        {t("perm.diff")}
      </button>
    );
  return <TaskState item={item} waiting={waiting} />;
}
function TaskState({
  item,
  waiting,
}: {
  readonly item: SubagentActivityItem;
  readonly waiting: boolean;
}) {
  const { t } = useI18n();
  let status = item.status;
  if (waiting) status = "waiting_approval";
  if (status === "pending")
    return <div className="text-right text-xs text-muted-foreground">{t("meter.queued")}</div>;
  return (
    <div
      className={cn(
        "flex shrink-0 items-center justify-end gap-1.5 text-xs",
        waiting && "text-[var(--warn)]",
        status === "completed" && "text-emerald-600 dark:text-emerald-400",
        (status === "failed" || status === "interrupted") && "text-rose-400"
      )}
    >
      {status === "running" && <Loader2 className="size-3.5 motion-safe:animate-spin" />}
      {waiting && <ShieldCheck className="size-3.5" />}
      {status === "completed" && <CheckCircle2 className="size-3.5" />}
      {t(SUBAGENT_STATUS_META[status].labelKey)}
    </div>
  );
}

function TaskRow({ item }: { readonly item: SubagentActivityItem }) {
  const dispatch = useDispatch();
  const sessionId = item.childSessionId;
  const waiting = item.status === "waiting_approval";
  const label = item.role || item.summary;
  return (
    <div
      data-testid={"delegated-task-" + item.id}
      className="flex min-h-[34px] items-center gap-3 text-[13px]"
    >
      <button
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
        type="button"
        onClick={() => void dispatch({ kind: "session.select", sessionId })}
      >
        <span className="flex w-2/5 max-w-[148px] items-center gap-2">
          <CliBrandIcon monochrome cliId={item.toolId} className="size-4 shrink-0" />
          <span className="truncate font-medium hover:underline">
            {resolveCliDisplayName(item.toolId)}
          </span>
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground" title={label}>
          {label}
        </span>
      </button>
      <TaskResult item={item} waiting={waiting} />
    </div>
  );
}

function useCompletionNotice(
  tasks: readonly SubagentActivityItem[],
  finished: boolean,
  open: boolean
) {
  const { scheduler } = useStaveGraph();
  const completedAt = tasks.reduce(
    (time, item) => Math.max(time, Date.parse(item.updatedAt) || 0),
    0
  );
  const deadline = scheduler.completionNoticeUntil(completedAt);
  const tracking = finished && !open;
  const expired = () => tracking && Date.now() >= deadline;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!tracking) return () => {};
      const timer = scheduler.onExpiry(deadline, notify);
      return () => timer.cancel();
    },
    [deadline, scheduler, tracking]
  );
  return useSyncExternalStore(subscribe, expired, expired);
}
function TaskSummary({ tasks }: { readonly tasks: readonly SubagentActivityItem[] }) {
  const { t } = useI18n();
  const total = (status: string) => tasks.filter((a) => a.status === status).length;
  const wait = total("waiting_approval");
  const failed = total("failed");
  const stopped = total("interrupted");
  const active = total("running");
  if (total("completed") === tasks.length)
    return (
      <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="size-3.5" />
        {t("meter.done")}
      </span>
    );
  if (wait || failed || stopped)
    return (
      <span className="flex items-center gap-3">
        {wait > 0 && (
          <span className="flex items-center gap-1.5 text-[var(--warn)]">
            <span className="size-1.5 rounded-full bg-current" />
            {t("meter.waiting", { count: wait })}
          </span>
        )}
        {failed > 0 && (
          <span className="flex items-center gap-1 text-rose-500 dark:text-rose-400">
            <CircleX className="size-3.5" />
            {t("meter.failed", { count: failed })}
          </span>
        )}
        {stopped > 0 && (
          <span className="text-rose-500 dark:text-rose-400">
            {t("meter.stopped", { count: stopped })}
          </span>
        )}
      </span>
    );
  if (active > 0)
    return (
      <span className="flex items-center gap-1.5 text-muted-foreground">
        <span className="size-1.5 rounded-full bg-sky-400" />
        {t("meter.running", { count: active })}
      </span>
    );
  return <span>{t("meter.queueCount", { count: total("pending") })}</span>;
}

const maxAgentIcons = 3;

function AgentIcons({ items }: { readonly items: readonly SubagentActivityItem[] }) {
  const agents = [...new Set(items.map((item) => item.toolId))].slice(0, maxAgentIcons);
  return (
    <span aria-hidden className="ml-auto hidden shrink-0 items-center gap-2 pl-2 @[340px]:flex">
      {agents.map((id) => (
        <CliBrandIcon key={id} cliId={id} className="size-4" />
      ))}
    </span>
  );
}

function TaskCount({ count }: { readonly count: number }) {
  const { t } = useI18n();
  if (count === 1) return t("meter.single");
  return t("meter.group", { count });
}

export function DelegatedTasks({ tasks }: { readonly tasks: readonly SubagentActivityItem[] }) {
  const [open, setOpen] = useState(false);
  const approvals = useSlice((s) => s.approvalsById);
  const projectId = useSlice((s) => s.activeProjectId);
  const items = withDecisions(tasks, Object.values(approvals), projectId);
  const finished = items.filter((a) => a.status === "completed").length;
  const hidden = useCompletionNotice(items, finished === items.length, open);
  if (hidden) return null;
  const compact = items.length <= compactCells;
  let rows = items;
  if (!compact) rows = items.toSorted((a, b) => rank[a.status] - rank[b.status]);
  return (
    <div className="solir-thread-column @container shrink-0 pb-2">
      <section
        data-testid="delegated-tasks"
        className={cn(
          "mx-auto border border-border/75 bg-card",
          open && "rounded-2xl",
          !open && "w-fit max-w-full rounded-full"
        )}
      >
        <button
          type="button"
          data-testid="worker-dock-toggle"
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-2xl px-4 py-2 text-xs tabular-nums hover:bg-foreground/[0.03]"
        >
          <Workflow className="size-4 shrink-0 rotate-90 text-muted-foreground" />
          <span className="shrink-0 text-[13px] font-medium">
            <TaskCount count={items.length} />
          </span>
          <span className={cn("ml-1 flex min-w-0", compact && "w-20", !compact && "w-40")}>
            <TaskMeter tasks={items} />
          </span>
          <span className="shrink-0 text-muted-foreground">
            {finished} / {items.length}
          </span>
          <span className="sr-only">
            <TaskSummary tasks={items} />
          </span>
          <AgentIcons items={items} />
          {open && <ChevronDown className="size-4 shrink-0 text-muted-foreground" />}
          {!open && <ChevronUp className="size-4 shrink-0 text-muted-foreground" />}
        </button>
        {open && (
          <div className="max-h-[min(23dvh,240px)] overflow-y-auto overscroll-contain border-t border-border/80 px-4 py-1.5">
            {rows.map((item) => (
              <TaskRow key={item.id} item={item} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
