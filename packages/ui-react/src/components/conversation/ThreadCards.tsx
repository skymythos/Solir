import {
  canReturnDelivery,
  currentCoordination,
  threadChoice,
  type ProjectThread,
} from "@solir/stave";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDashed,
  CirclePause,
  LoaderCircle,
  ShieldQuestion,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { modelChoiceLabel } from "../../lib/engineLabels";
import { cn } from "../../lib/utils";
import { useOpenThread } from "./useProjectThreads";
import { Button } from "../ui/button";
import { BatchControls, SelectThread, StartThreads } from "./ThreadStartControls";
import { useCoordinationRefresh } from "../ui/useProjectRefresh";

const labels = {
  stopping: ["thread.stopping", CirclePause, "text-muted-foreground"],
  inspect: ["threads.inspect", AlertCircle, "text-amber-600 dark:text-amber-400"],
  no_changes: ["threads.noChanges", AlertCircle, "text-destructive"],
  review: ["threads.needsReview", CircleDashed, "text-primary"],
  verified: ["threads.verifiedLocal", CheckCircle2, "text-[var(--ok)]"],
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

function threadDescription(row: ProjectThread) {
  const assignment = row.suggestion?.prompt || row.child?.title;
  if (["inspect", "continued", "pending", "no_changes"].includes(row.status)) return assignment;
  const report = row.activity;
  if (!report) return assignment;
  return report.deliveryError || report.summary || report.output || assignment;
}

export function ThreadProblem({ row }: { readonly row: ProjectThread }) {
  if (row.status === "inspect" && row.child) return <InspectThread id={row.child.id} />;
  if (!row.child || row.status !== "failed" || !row.activity?.deliveryError) return null;
  return (
    <p role="alert" className="px-4 py-3 text-xs wrap-anywhere text-destructive">
      {row.activity.deliveryError}
    </p>
  );
}

function InspectThread({ id }: { readonly id: string }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const item = useSlice((s) =>
    currentCoordination(s)?.inspections.find((entry) => entry.threadIds.includes(id))
  );
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-3 text-xs leading-5 text-muted-foreground">
      <p className="min-w-0 flex-1">
        {(item?.stopRequired && t("coordination.stopHint")) || t("coordination.resultHint")}
      </p>
      {item && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void dispatch({ kind: "nav.setSettingsSection", section: "projects" })}
        >
          {t("coordination.inspections")}
        </Button>
      )}
    </div>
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
  const showStatus = ["inspect", "no_changes", "stopping", "verified", "review"].includes(
    row.status
  );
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
        {showStatus && (
          <span className="text-xs text-muted-foreground">{t(labels[row.status][0])}</span>
        )}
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
          {canReturnDelivery(row.status) && (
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
  return <ThreadBatch rows={rows} />;
}

function ThreadBatch({ rows }: { readonly rows: readonly ProjectThread[] }) {
  const ids = useSlice((state) => state.projectThreads.selectedStarts);
  const pending = rows.filter((row) => row.status === "pending" && row.suggestion?.proposal);
  const selected = rows.filter((row) => ids?.includes(row.id));
  const showControls = pending.length > 0 || selected.length > 0;
  const monitor = useCoordinationRefresh(showControls);
  return (
    <div ref={monitor} data-testid="project-task-cards" className="my-3 grid w-full min-w-0 gap-2">
      {rows.map((row) => (
        <div
          key={row.id}
          data-testid="project-task"
          data-status={row.status}
          className="flex min-w-0 items-center gap-2 rounded-xl border border-border/80 bg-card/60 has-checked:border-primary/60"
        >
          {((row.status === "pending" && pending.length > 1) || selected.includes(row)) && (
            <SelectThread row={row} selected={selected.includes(row)} />
          )}
          <ThreadLink row={row} />
          {row.status === "pending" && (
            <span className="shrink-0 pr-3">
              <StartThreads rows={[row]} />
            </span>
          )}
        </div>
      ))}
      {showControls && <BatchControls pending={pending} selected={selected} />}
    </div>
  );
}
