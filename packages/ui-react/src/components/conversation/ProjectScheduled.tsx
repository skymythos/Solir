import { CalendarClock, Plus } from "lucide-react";
import { useState } from "react";
import type { AutomationSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { AutomationRunHistoryDrawer, historyPageSize } from "../dialogs/AutomationRunHistoryDrawer";
import { Button } from "../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

function useSchedules() {
  const projectId = useSlice((s) => s.activeProjectId);
  const tasks = useSlice((s) => s.automations);
  return tasks.filter(
    (task) =>
      projectId &&
      task.projectId === projectId &&
      (task.triggerKind === "cron" || task.triggerKind === "one_shot")
  );
}

export function ScheduledTab({ active, open }: { active: boolean; open: () => void }) {
  const { t } = useI18n();
  const tasks = useSchedules();
  const [expanded, set] = useState(false);
  if (!active && !tasks.length) return null;
  const label = t("threads.scheduled");
  if (active)
    return (
      <Button
        type="button"
        size="icon-sm"
        variant="secondary"
        title={label}
        aria-label={label}
        aria-pressed
        onClick={open}
      >
        <CalendarClock />
      </Button>
    );
  return (
    <Popover open={expanded} onOpenChange={set}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          title={label}
          aria-label={t("threads.moreTabs")}
        >
          <Plus />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            set(false);
            open();
          }}
        >
          <CalendarClock />
          {label}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

function ScheduleRow({ task }: { task: AutomationSummary }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const connected = useSlice((s) => s.connected);
  const summary = useSlice((s) => s.automationRunHistory[task.id]);
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen(!open);
    if (!open && connected)
      void dispatch({
        kind: "automation.refreshHistory",
        automationId: task.id,
        limit: historyPageSize,
      });
  };
  return (
    <li className="space-y-1 border-b border-border/60 pb-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="flex w-full cursor-pointer items-start gap-2 rounded-lg p-2 text-left text-[13px] hover:bg-secondary"
      >
        <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{task.name}</span>
          <span className="text-xs text-muted-foreground wrap-anywhere">{task.schedule}</span>
        </span>
        <span className="text-xs text-muted-foreground">
          {task.enabled && t("automation.enabledLabel")}
          {!task.enabled && t("automation.disabledLabel")}
        </span>
      </button>
      {open && (
        <AutomationRunHistoryDrawer
          automation={task}
          summary={summary}
          onClose={() => setOpen(false)}
        />
      )}
    </li>
  );
}

export function ProjectScheduled() {
  const { t } = useI18n();
  const tasks = useSchedules();
  return (
    <section
      data-testid="project-scheduled"
      className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto p-3"
    >
      <h2 className="px-2 pt-1.5 pb-4 text-[20px] font-semibold tracking-tight">
        {t("threads.scheduled")}
      </h2>
      {!tasks.length && (
        <p className="px-2 text-[13px] text-muted-foreground">{t("threads.noScheduled")}</p>
      )}
      <ul className="grid gap-1">
        {tasks.map((task) => (
          <ScheduleRow key={task.id} task={task} />
        ))}
      </ul>
    </section>
  );
}
