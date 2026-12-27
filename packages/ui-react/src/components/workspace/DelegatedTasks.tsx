import { TaskMeter, rank } from "./TaskMeter";
import { useState, useSyncExternalStore, useCallback } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ListChecks,
  CircleX,
  Loader2,
} from "lucide-react";
import type { SubagentActivityItem } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { CliBrandIcon, resolveCliDisplayName } from "../CliBrandIcon";
import { permissionLabels } from "../AgentPermissions";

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
    if (graph.getState().activeSessionId !== item.parentSessionId) return;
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
        className="flex w-24 cursor-pointer items-center justify-center gap-1.5 rounded-md bg-secondary py-1.5 text-xs hover:bg-foreground/10"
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
    return (
      <div className="w-24 text-center text-xs text-muted-foreground">{t("meter.queued")}</div>
    );
  return (
    <div
      className={cn(
        "flex w-24 items-center justify-center gap-1.5 text-xs",
        waiting && "text-[var(--warn)]",
        (status === "failed" || status === "interrupted") && "text-rose-400"
      )}
    >
      {status === "running" && <Loader2 className="size-3.5 motion-safe:animate-spin" />}
      {waiting && <AlertTriangle className="size-3.5" />}
      {t(SUBAGENT_STATUS_META[status].labelKey)}
    </div>
  );
}

function TaskRow({ item }: { readonly item: SubagentActivityItem }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const sessionId = item.childSessionId;
  const waiting = item.status === "waiting_approval";
  const fileList = item.changedFiles?.join(", ");
  const summary = fileList || item.summary;
  return (
    <div className="border-b border-border/60 last:border-b-0">
      <div className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
        <button
          className="flex w-44 cursor-pointer items-center gap-2.5 text-left"
          type="button"
          onClick={() => void dispatch({ kind: "session.select", sessionId })}
        >
          <CliBrandIcon cliId={item.toolId} className="size-4 shrink-0" />
          <span className="grid min-w-0 gap-0.5">
            <span className="truncate font-medium hover:underline">{item.role}</span>
            <span className="text-xs text-muted-foreground">
              {resolveCliDisplayName(item.toolId)}
            </span>
          </span>
        </button>
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className={cn("truncate text-xs", fileList && "font-mono")} title={summary}>
            {summary}
          </span>
        </span>
        {item.permission && (
          <span className="text-xs text-muted-foreground">
            {t(permissionLabels[item.permission])}
          </span>
        )}
        {waiting && (
          <button
            className="cursor-pointer hover:underline"
            type="button"
            onClick={() => void dispatch({ kind: "session.select", sessionId })}
          >
            <TaskResult item={item} waiting />
          </button>
        )}
        {!waiting && <TaskResult item={item} waiting={false} />}
      </div>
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
export function DelegatedTasks({ tasks }: { readonly tasks: readonly SubagentActivityItem[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const approvals = useSlice((s) => s.approvalsById);
  const sessions = new Set(
    Object.values(approvals)
      .filter((a) => a.status === "pending")
      .map((a) => a.sessionId)
  );
  const items = tasks.map((task): SubagentActivityItem => {
    if (sessions.has(task.childSessionId)) return { ...task, status: "waiting_approval" };
    return task;
  });
  const finished = items.filter((a) => a.status === "completed").length;
  const hidden = useCompletionNotice(items, finished === items.length, open);
  if (hidden) return null;
  return (
    <div className="solir-thread-column shrink-0 pb-2">
      <section
        data-testid="delegated-tasks"
        className="@container rounded-2xl border border-border/75 bg-card/75"
      >
        {open && (
          <div className="max-h-[min(33vh,270px)] overflow-y-auto overscroll-contain border-b border-border/80 px-3.5">
            {items
              .toSorted((a, b) => rank[a.status] - rank[b.status])
              .map((item) => (
                <TaskRow key={item.id} item={item} />
              ))}
          </div>
        )}
        <button
          type="button"
          aria-expanded={open}
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false);
          }}
          onClick={() => setOpen((prev) => !prev)}
          className="grid min-h-11 w-full cursor-pointer grid-cols-[auto_1fr_16px] items-center gap-x-3 gap-y-2 rounded-2xl px-3.5 py-2 text-xs tabular-nums hover:bg-foreground/[0.03] @[530px]:grid-cols-[128px_minmax(0,1fr)_144px_16px]"
        >
          <span className="flex shrink-0 items-center gap-2">
            <ListChecks className="size-4 text-muted-foreground" />
            <span className="text-[13px] font-medium">{t("meter.tasks")}</span>
            <span className="font-medium">
              {finished}
              <span className="text-muted-foreground"> / {items.length}</span>
            </span>
          </span>
          <span className="col-span-full row-start-2 flex justify-center @[530px]:col-span-1 @[530px]:row-start-auto">
            <TaskMeter tasks={items} />
          </span>
          <span className="flex justify-end">
            <TaskSummary tasks={items} />
          </span>
          {open && <ChevronDown className="size-4 shrink-0 text-muted-foreground" />}
          {!open && <ChevronUp className="size-4 shrink-0 text-muted-foreground" />}
        </button>
      </section>
    </div>
  );
}
