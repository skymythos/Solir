import { RepairBudget } from "../ui/CoordinationBudget";
import { ChevronsRight, Play, RefreshCw } from "lucide-react";
import {
  compatibleAssignments,
  currentCoordination,
  firstCoordinationRead,
  isSessionCliLocked,
  projectCapacity,
  readyToStart,
  type ProjectThread,
} from "@solir/stave";
import { useI18n, type TranslateFn } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";

const pairSize = 2;

function batchProblem(rows: readonly ProjectThread[], limit: number, t: TranslateFn) {
  if (!rows.length) return "";
  if (!rows.every(readyToStart)) return t("threads.changed");
  if (!compatibleAssignments(rows)) return t("threads.conflict");
  if (rows.length > limit) return t("threads.capacityExceeded", { limit });
  return "";
}

function startControl(count: number, selected: boolean, t: TranslateFn) {
  if (selected)
    return { id: "project-start-selected", label: t("threads.startSelected", { count }) };
  if (count === pairSize) return { id: "project-start-pair", label: t("threads.pair") };
  return { id: "project-start", label: t("threads.start") };
}

export function SelectThread({
  row,
  selected,
}: {
  readonly row: ProjectThread;
  readonly selected: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const locked = useSlice(isSessionCliLocked);
  return (
    <input
      className="ml-3 size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-default"
      type="checkbox"
      data-testid="project-select-task"
      checked={selected}
      disabled={locked || (!selected && !readyToStart(row))}
      aria-label={t("threads.selectTask", { title: row.title })}
      onChange={(event) =>
        void dispatch({
          kind: "project.selectThread",
          viewKey,
          id: row.id,
          selected: event.currentTarget.checked,
        })
      }
    />
  );
}

export function StartThreads({
  rows,
  selected = false,
}: {
  readonly rows: readonly ProjectThread[];
  readonly selected?: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const locked = useSlice(
    (s) =>
      isSessionCliLocked(s) ||
      s.isStreaming ||
      !!s.pendingReceipts[s.activeSessionId] ||
      !!s.stopBySession[s.activeSessionId]
  );
  const connected = useSlice((s) => s.connected);
  const policy = useSlice(currentCoordination);
  const loading = useSlice(firstCoordinationRead);
  const { limit } = projectCapacity(policy);
  const { id, label } = startControl(rows.length, selected, t);
  const Icon = (rows.length > 1 && ChevronsRight) || Play;
  let reason = batchProblem(rows, limit, t);
  if (loading) reason = t("coordination.waiting");
  if (locked) reason = t("thread.waitTurn");
  if (!connected) reason = t("threads.disconnected");
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-testid={id}
      className="h-7 shrink-0 gap-1 rounded-lg px-2.5 text-xs shadow-none"
      disabled={!!reason}
      title={reason || label}
      onClick={() =>
        void dispatch({
          kind: "project.startThreads",
          viewKey,
          ids: rows.map((row) => row.id),
          coordinationRevision: policy?.revision ?? "",
        })
      }
    >
      <Icon className="size-3" />
      {label}
    </Button>
  );
}

function CapacityNotice({ selected }: { readonly selected: readonly ProjectThread[] }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const projectId = useSlice((s) => s.activeProjectId);
  const request = useSlice((s) => s.coordinationRequest);
  const { limit, available } = projectCapacity(useSlice(currentCoordination));
  const loading = useSlice(firstCoordinationRead);
  const failed = request?.projectId === projectId && request.status === "failed";
  const reason = batchProblem(selected, limit, t);
  if (loading) return <output>{t("coordination.waiting")}</output>;
  return (
    <div className="flex items-center gap-1">
      <output>
        {t("threads.capacity", { selected: selected.length, limit, available })}
        {reason && <span className="block text-amber-700 dark:text-amber-400">{reason}</span>}
        {failed && <span className="block">{t("coordination.loadFailure")}</span>}
      </output>
      {projectId && (failed || !available || reason) && (
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={t("coordination.refresh")}
          onClick={() => void dispatch({ kind: "project.coordinationRefresh", projectId })}
        >
          <RefreshCw />
        </Button>
      )}
    </div>
  );
}

export function BatchControls({
  pending,
  selected,
}: {
  readonly pending: readonly ProjectThread[];
  readonly selected: readonly ProjectThread[];
}) {
  const { limit } = projectCapacity(useSlice(currentCoordination));
  const pair = pending.length === pairSize && limit >= pairSize && compatibleAssignments(pending);
  const edit = pending.some((row) => row.suggestion?.proposal?.useWorktree);
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
      <div className="grid min-w-0 flex-1 gap-0.5 leading-5">
        <CapacityNotice selected={selected} />
        {edit && <RepairBudget />}
      </div>
      {selected.length > 0 && <StartThreads rows={selected} selected />}
      {!selected.length && pair && <StartThreads rows={pending} />}
    </div>
  );
}
