import {
  compatibleAssignments,
  projectBatchSize,
  readyToStart,
  threadChoice,
  type ProjectThread,
} from "@solir/stave";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  ChevronsRight,
  Circle,
  CircleDashed,
  CirclePause,
  LoaderCircle,
  Play,
  ShieldQuestion,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { modelChoiceLabel } from "../../lib/engineLabels";
import { cn } from "../../lib/utils";
import { useOpenThread } from "./useProjectThreads";
import { Button } from "../ui/button";

const labels = {
  pending: ["threads.pending", CircleDashed, "text-muted-foreground"],
  running: ["threads.running", LoaderCircle, "text-primary motion-safe:animate-spin"],
  completed: ["threads.completed", CheckCircle2, "text-[var(--ok)]"],
  waiting_approval: ["threads.waiting", ShieldQuestion, "text-amber-600 dark:text-amber-400"],
  failed: ["threads.failed", AlertCircle, "text-destructive"],
  interrupted: ["threads.interrupted", CirclePause, "text-muted-foreground"],
  unavailable: ["threads.unavailable", AlertCircle, "text-muted-foreground"],
  idle: ["threads.idle", Circle, "text-muted-foreground"],
  continued: ["threads.continued", ChevronRight, "text-muted-foreground"],
} as const;

export function ThreadStatus({
  row,
  compact,
}: {
  readonly row: ProjectThread;
  readonly compact?: boolean;
}) {
  const { t } = useI18n();
  const [key, Icon, color] = labels[row.status];
  return (
    <span
      className="inline-flex min-w-0 shrink-0 items-center gap-1 text-xs text-muted-foreground"
      title={t(key)}
    >
      <Icon className={cn("size-3.5 shrink-0", color)} aria-hidden="true" />
      <span className={cn(compact && "sr-only")}>{t(key)}</span>
    </span>
  );
}

export function StartThreads({ rows }: { readonly rows: readonly ProjectThread[] }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const locked = useSlice(
    (s) =>
      s.composerSending ||
      s.isStreaming ||
      !!s.composerReview ||
      !!s.pendingReceipts[s.activeSessionId]
  );
  const busy = locked || !rows.every(readyToStart);
  const connected = useSlice((s) => s.connected);
  const pair = rows.length === projectBatchSize;
  const Icon = (pair && ChevronsRight) || Play;
  let label = t("threads.start");
  if (pair) label = t("threads.pair");
  let title = label;
  if (busy) title = t("thread.waitTurn");
  if (!connected) title = t("threads.disconnected");
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-testid={(pair && "project-start-pair") || "project-start"}
      className="h-7 shrink-0 gap-1 rounded-lg px-2.5 text-xs shadow-none"
      disabled={busy || !connected}
      title={title}
      onClick={() =>
        void dispatch({ kind: "project.startThreads", viewKey, ids: rows.map((r) => r.id) })
      }
    >
      <Icon className="size-3" />
      {label}
    </Button>
  );
}

function threadDescription(row: ProjectThread) {
  if (row.status === "pending") return row.suggestion?.prompt;
  return (
    row.activity?.summary || row.activity?.output || row.suggestion?.prompt || row.child?.title
  );
}

function TaskOptions({ row }: { readonly row: ProjectThread }) {
  const { t } = useI18n();
  const view = useSlice((s) => s.projectThreads);
  const task = row.suggestion;
  const runtime = useSlice((s) => s.clis.find((c) => c.id === task?.toolId));
  if (!task || row.status !== "pending") return null;
  const scope = (task.proposal?.useWorktree && t("threads.write")) || t("threads.read");
  const { model, effort } = threadChoice(view, task);
  return (
    <span className="truncate text-[11px] text-muted-foreground">
      {[scope, modelChoiceLabel({ model, effort }, runtime, t)].join(" · ")}
    </span>
  );
}

export function ThreadLink({
  row,
  compact,
}: {
  readonly row: ProjectThread;
  readonly compact?: boolean;
}) {
  const { t } = useI18n();
  const open = useOpenThread();
  const pending = row.status === "pending";
  return (
    <button
      type="button"
      aria-label={t("threads.openDetails", { title: row.title })}
      className={cn(
        "group flex w-full min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-xl px-3 py-2.5 text-left hover:bg-foreground/[0.035]",
        compact && "px-2.5"
      )}
      title={row.title}
      onClick={() => open(row.id)}
    >
      <span className="mt-0.5 inline-flex">
        <ThreadStatus row={row} compact />
      </span>
      <span className="grid min-w-0 flex-1 gap-1">
        <span
          className={cn(
            "break-words text-[13px] leading-[18px] font-medium",
            compact && "truncate"
          )}
        >
          {row.title}
        </span>
        <span
          className={cn(
            "line-clamp-2 text-xs leading-[18px] text-muted-foreground wrap-anywhere",
            compact && "line-clamp-1"
          )}
        >
          {threadDescription(row)}
        </span>
        {!compact && <TaskOptions row={row} />}
      </span>
      {(!pending || compact) && (
        <span className="flex shrink-0 items-center gap-0.5 self-center text-xs text-muted-foreground group-hover:text-foreground">
          {row.status === "completed" && (
            <span className={cn(compact && "hidden")}>{t("threads.review")}</span>
          )}
          <ChevronRight className="size-3.5" />
        </span>
      )}
    </button>
  );
}

export function ThreadCards({ rows }: { readonly rows?: readonly ProjectThread[] }) {
  if (!rows?.length) return null;
  const pending = rows.filter((row) => row.status === "pending" && row.suggestion?.proposal);
  const pair = pending.length === projectBatchSize && compatibleAssignments(pending);
  return (
    <div data-testid="project-task-cards" className="my-3 grid w-full min-w-0 gap-2">
      {rows.map((row) => (
        <div
          key={row.id}
          data-testid="project-task"
          data-status={row.status}
          className="flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-card/60"
        >
          <ThreadLink row={row} />
          {row.status === "pending" && (
            <span className="shrink-0 pr-3">
              <StartThreads rows={[row]} />
            </span>
          )}
        </div>
      ))}
      {pair && (
        <div className="flex justify-end">
          <StartThreads rows={pending} />
        </div>
      )}
    </div>
  );
}
