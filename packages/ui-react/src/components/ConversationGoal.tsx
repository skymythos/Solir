import { percentScale, millis, seconds } from "../lib/units";
import { goalStatus } from "@solir/protocol";
import { useState } from "react";
import { Check, ChevronDown, Pause, Play, Target, Trash2, PenLine } from "lucide-react";
import type { SessionGoal } from "@solir/protocol";
import { useGoalClock } from "../primitives/useGoalClock";
import { useI18n, type MessageKey } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { GoalEditor } from "./GoalEditor";

const clockDigits = 2;

const statusLabels: Readonly<Record<string, MessageKey>> = {
  active: "goal.active",
  paused: "goal.paused",
  complete: "goal.complete",
  usageLimited: "goal.usageLimited",
  budgetLimited: "goal.budgetLimited",
  blocked: "goal.blocked",
};
const reasons: Readonly<Record<string, MessageKey>> = {
  stopped: "goal.stopped",
  usage: "goal.usage",
  budget: "goal.budgetHint",
  blocked: "goal.stalled",
  stalled: "goal.stalled",
  restart: "goal.restart",
  queue: "goal.queued",
  changed: "goal.changed",
  busy: "goal.changed",
  meter: "goal.meter",
  admission: "goal.admission",
  storage: "goal.failed",
  error: "goal.admission",
};
function elapsed(ms: number) {
  const sec = Math.floor(ms / millis.second);
  return [
    Math.floor(sec / seconds.hour),
    Math.floor(sec / seconds.minute) % seconds.minute,
    sec % seconds.minute,
  ]
    .map((n) => String(n).padStart(clockDigits, "0"))
    .join(":");
}

function GoalUsage({ goal }: { readonly goal: SessionGoal }) {
  const { t, locale } = useI18n();
  const now = useGoalClock(goal.status === goalStatus.active && goal.startedAtMs > 0n);
  let ms = Number(goal.timeUsedMs);
  if (goal.startedAtMs > 0n) ms += Math.max(0, now * millis.second - Number(goal.startedAtMs));
  const format = new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 });
  return (
    <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground tabular-nums">
      <span>
        {t("goal.used", {
          used: format.format(goal.tokensUsed),
          budget: format.format(goal.budgetTokens),
        })}
      </span>
      <span>{t("goal.elapsed", { time: elapsed(ms) })}</span>
    </div>
  );
}

function GoalActions({
  goal,
  version,
  close,
}: {
  readonly goal: SessionGoal;
  readonly version: number;
  readonly close: () => void;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const busy = useSlice((s) => s.goalBusy);
  const show = (sheet: "edit" | "clear" | "resume") => {
    close();
    void dispatch({ kind: "session.goal", action: "show", sheet });
  };
  const apply = (action: "pause" | "complete") => {
    close();
    void dispatch({ kind: "session.goal", action, version });
  };
  return (
    <div className="flex flex-wrap items-center gap-1 border-t border-border/60 pt-2">
      {goal.status === goalStatus.active && (
        <Button size="sm" disabled={busy} variant="secondary" onClick={() => apply("pause")}>
          <Pause />
          {t("goal.pause")}
        </Button>
      )}
      {goal.status !== goalStatus.complete &&
        goal.status !== goalStatus.active &&
        goal.tokensUsed < goal.budgetTokens && (
          <Button size="sm" disabled={busy} variant="secondary" onClick={() => show("resume")}>
            <Play />
            {t("goal.resume")}
          </Button>
        )}
      <div className="ml-auto flex">
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={busy}
          aria-label={t("goal.edit")}
          title={t("goal.edit")}
          onClick={() => show("edit")}
        >
          <PenLine />
        </Button>
        {goal.status !== goalStatus.complete && (
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={busy}
            aria-label={t("goal.mark")}
            title={t("goal.mark")}
            onClick={() => apply("complete")}
          >
            <Check />
          </Button>
        )}
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={busy}
          aria-label={t("goal.clear")}
          title={t("goal.clear")}
          onClick={() => show("clear")}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}

export function GoalChip() {
  const session = useSlice((s) => s.sessions.find((x) => x.id === s.activeSessionId));
  const [open, setOpen] = useState(false);
  const { t } = useI18n();
  const goal = session?.goal;
  if (!goal) return null;
  const status = t(statusLabels[goal.status] ?? "goal.paused");
  const info = reasons[goal.reason];
  const percent = Math.min(
    percentScale,
    Math.round((percentScale * Number(goal.tokensUsed)) / Math.max(1, Number(goal.budgetTokens)))
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          data-testid="solir-goal-chip"
          type="button"
          title={goal.objective}
          className="mb-1 flex max-w-full cursor-pointer items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs text-muted-foreground hover:bg-secondary"
        >
          <Target className="size-3.5 shrink-0" />
          <span className="shrink-0 font-medium text-foreground">{status}</span>
          <span className="min-w-0 truncate">{goal.objective}</span>
          <span className="ml-auto shrink-0 tabular-nums">{percent}%</span>
          <ChevronDown className="size-3.5 shrink-0" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(23rem,90vw)] space-y-2.5 rounded-2xl p-3.5">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <Target className="size-4" />
          {status}
        </div>
        <p className="solir-thin-scroll max-h-40 overflow-y-auto text-[13px] whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
          {goal.objective}
        </p>
        {info && <p className="text-xs text-muted-foreground">{t(info)}</p>}
        <progress
          className="block h-1 w-full overflow-hidden rounded-full accent-foreground"
          max={percentScale}
          value={percent}
          aria-label={t("goal.budget")}
        />
        <GoalUsage goal={goal} />
        <GoalActions goal={goal} version={session.goalVersion ?? 0} close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

export function ConversationGoal() {
  const sheet = useSlice((s) => s.goalSheet);
  return (
    <>
      <GoalChip />
      {sheet && <GoalEditor sheet={sheet} />}
    </>
  );
}

export function GoalMenuItem() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  return (
    <button
      type="button"
      onClick={() => void dispatch({ kind: "session.goal", action: "show", sheet: "set" })}
      className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] hover:bg-secondary"
    >
      <Target className="size-4" />
      {t("goal.set")}
    </button>
  );
}
