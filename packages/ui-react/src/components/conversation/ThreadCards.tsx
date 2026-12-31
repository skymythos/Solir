import { elapsedLabel, useCurrentMinute } from "../ui/relativeTime";
import { useId } from "react";
import {
  currentCoordination,
  threadPullRequestState,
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
  MessageCircleQuestion,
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
import { useGoalClock } from "../../primitives/useGoalClock";
import { formatShortDuration } from "../../lib/turnActivityModel";
import { resolveCliDisplayName } from "../../lib/runtimeOptions";
import { millis } from "../../lib/units";

const labels = {
  stopping: ["thread.stopping", CirclePause, "text-muted-foreground"],
  inspect: ["threads.inspect", AlertCircle, "text-muted-foreground"],
  no_changes: ["threads.noChanges", AlertCircle, "text-destructive"],
  landing: ["threads.landing", CircleDashed, "text-muted-foreground"],
  merged: ["threads.merged", CheckCircle2, "text-muted-foreground"],
  review: ["threads.needsReview", CircleDashed, "text-primary"],
  verified: ["threads.verifiedLocal", CheckCircle2, "text-muted-foreground"],
  pending: ["threads.pending", CircleDashed, "text-muted-foreground"],
  running: ["threads.running", LoaderCircle, "text-primary motion-safe:animate-spin"],
  completed: ["threads.completed", CheckCircle2, "text-muted-foreground"],
  waiting_input: ["threads.needsReply", MessageCircleQuestion, "text-muted-foreground"],
  waiting_approval: ["threads.waiting", ShieldQuestion, "text-muted-foreground"],
  failed: ["threads.failed", AlertCircle, "text-destructive"],
  interrupted: ["threads.interrupted", CirclePause, "text-muted-foreground"],
  unavailable: ["threads.unavailable", AlertCircle, "text-muted-foreground"],
  idle: ["threads.idle", Circle, "text-muted-foreground"],
  continued: ["threads.continued", ChevronRight, "text-muted-foreground"],
} as const;

type ThreadProps = { readonly row: ProjectThread; readonly compact?: boolean };

export function ThreadStatus({ row, compact }: ThreadProps) {
  const { t } = useI18n();
  const phase = threadPullRequestState(row);
  const [key, Icon, color] = labels[phase || row.status];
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
  const preference = useSlice((s) => currentCoordination(s)?.newThreads);
  const task = row.suggestion;
  const runtime = useSlice((s) => s.clis.find((c) => c.id === task?.toolId));
  if (!task || row.status !== "pending") return null;
  const scope = (task.proposal?.useWorktree && t("threads.write")) || t("threads.read");
  const { model, effort } = threadChoice(view, task, preference);
  return (
    <span className="truncate text-[11px] text-muted-foreground">
      {[scope, modelChoiceLabel({ model, effort }, runtime, t)].join(" · ")}
    </span>
  );
}

function UpdatedAt({ row }: { readonly row: ProjectThread }) {
  const { t } = useI18n();
  const minute = useCurrentMinute();
  const updatedAt = row.activity?.updatedAt || row.child?.updatedAt;
  if (!updatedAt) return null;
  const updated = Date.parse(updatedAt);
  if (!Number.isFinite(updated)) return null;
  return (
    <time dateTime={updatedAt} className="shrink-0 text-xs text-muted-foreground tabular-nums">
      {elapsedLabel(minute - Math.floor(updated / millis.minute), t)}
    </time>
  );
}

function agentId(row: ProjectThread) {
  return row.child?.cli || row.activity?.toolId;
}

export function ThreadLink({ row, compact }: ThreadProps) {
  const { t } = useI18n();
  const open = useOpenThread();
  const agent = agentId(row);
  return (
    <button
      type="button"
      aria-label={t("threads.openDetails", { title: row.title })}
      className={cn(
        "flex min-w-0 cursor-pointer items-center gap-2 rounded-lg text-left hover:bg-foreground/[0.035]",
        compact && "min-h-12 w-full pr-5 pl-7 text-[13px]",
        !compact && "flex-1 px-3 py-2.5"
      )}
      title={row.title}
      onClick={() => open(row.id)}
    >
      {compact && (
        <span className="mr-auto truncate">
          {row.title}
          {agent && (
            <span className="ml-2 text-xs text-muted-foreground">
              {resolveCliDisplayName(agent)}
            </span>
          )}
        </span>
      )}
      {compact && <UpdatedAt row={row} />}
      {!compact && (
        <>
          <ThreadStatus row={row} compact />
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="text-[13px] leading-[18px] font-medium break-words">{row.title}</span>
            <span className="line-clamp-2 text-xs leading-[18px] text-muted-foreground wrap-anywhere">
              {row.suggestion?.prompt}
            </span>
            <TaskOptions row={row} />
          </span>
        </>
      )}
    </button>
  );
}

export function ThreadCards({ rows }: { readonly rows?: readonly ProjectThread[] }) {
  if (!rows?.length) return null;
  return <ThreadBatch rows={rows} />;
}

function useAssignmentTime(row: ProjectThread) {
  const start = row.activity?.startedAtUnixMs;
  const running = row.status === "running";
  const now = useGoalClock(running && !!start);
  if (row.status === "continued") return "";
  if (!running) return formatShortDuration(row.activity?.durationMs ?? 0);
  if (!start) return "";
  const elapsed = Math.max(0, now - Math.floor(start / millis.second));
  return formatShortDuration(elapsed * millis.second) || "0s";
}

function AssignmentLink({ row }: { readonly row: ProjectThread }) {
  const { t } = useI18n();
  const open = useOpenThread();
  const elapsed = useAssignmentTime(row);
  const statusId = useId();
  const [key] = labels[row.status];
  const agent = agentId(row);
  let state = t(key);
  if (row.status === "running" && agent) {
    state = t("threads.agentWorking", { agent: resolveCliDisplayName(agent) });
  }
  return (
    <button
      type="button"
      data-testid="project-task"
      data-status={row.status}
      aria-label={t("threads.openDetails", { title: row.title })}
      aria-describedby={statusId}
      title={row.title}
      onClick={() => open(row.child?.id || row.id)}
      className="flex min-h-10 w-fit min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-[10px] border border-border/85 px-4 py-2 text-left hover:bg-foreground/[0.035]"
    >
      <span
        aria-hidden="true"
        className={cn(
          "mr-1 size-1.5 shrink-0 rounded-full bg-current",
          "text-foreground/25",
          row.status === "running" && "motion-safe:animate-pulse"
        )}
      />
      <span className="min-w-0 truncate text-sm">{row.title}</span>
      <span id={statusId} className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {state}
        {elapsed && " · " + elapsed}
      </span>
    </button>
  );
}

function ThreadBatch({ rows }: { readonly rows: readonly ProjectThread[] }) {
  const ids = useSlice((state) => state.projectThreads.selectedStarts);
  const pending = rows.filter((row) => row.status === "pending" && row.suggestion?.proposal);
  const selected = rows.filter((row) => ids?.includes(row.id));
  const showControls = pending.length > 0 || selected.length > 0;
  const monitor = useCoordinationRefresh(showControls);
  return (
    <div ref={monitor} data-testid="project-task-cards" className="my-3 grid w-full min-w-0 gap-2">
      {rows.map((row) => {
        if (row.status !== "pending" && !selected.includes(row))
          return <AssignmentLink key={row.child?.id || row.id} row={row} />;
        return (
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
        );
      })}
      {showControls && <BatchControls pending={pending} selected={selected} />}
    </div>
  );
}
