import type { SubagentActivityItem, SubagentStatusName } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { SUBAGENT_STATUS_META } from "./SubagentInspectorSections";

const maximumCells = 120;
export const compactCells = 8;
const compactWidth = 248;

const colors: Record<SubagentStatusName, string> = {
  pending: "bg-foreground/12",
  running: "bg-sky-500 dark:bg-sky-400/85",
  waiting_approval: "bg-amber-500 dark:bg-amber-400",
  failed: "bg-rose-500 dark:bg-rose-400",
  interrupted: "bg-rose-500 dark:bg-rose-400",
  completed: "bg-emerald-500 dark:bg-emerald-400/80",
};
export const rank: Record<SubagentStatusName, number> = {
  waiting_approval: 0,
  failed: 1,
  interrupted: 2,
  running: 3,
  pending: 4,
  completed: 5,
};
export function cellsFor(tasks: readonly SubagentActivityItem[]) {
  if (tasks.length <= maximumCells) return tasks.map((task) => [task]);
  return Array.from({ length: maximumCells }, (_, i) =>
    tasks.slice(
      Math.floor((i * tasks.length) / maximumCells),
      Math.floor(((i + 1) * tasks.length) / maximumCells)
    )
  );
}
export function TaskMeter({ tasks }: { readonly tasks: readonly SubagentActivityItem[] }) {
  const { t } = useI18n();
  const cells = cellsFor(tasks);
  const compact = cells.length <= compactCells;
  const columns = Math.ceil(cells.length / Math.ceil(cells.length / 30));
  let style = {
    gridTemplateColumns: "repeat(" + columns + ",minmax(0,1fr))",
    maxWidth: columns * 10 - 2,
  };
  if (compact) style = { ...style, maxWidth: compactWidth };
  return (
    <span className="flex min-w-0 flex-1 items-center justify-center" aria-hidden>
      <span className={cn("grid w-full gap-[2px]", compact && "gap-1")} style={style}>
        {cells.map((group) => {
          const item = group.reduce((a, b) => {
            if (rank[a.status] < rank[b.status]) return a;
            return b;
          });
          let label = t(SUBAGENT_STATUS_META[item.status].labelKey);
          if (item.status === "pending") label = t("meter.queued");
          let tip = item.role + " · " + label;
          if (group.length > 1) tip = t("meter.group", { count: group.length }) + " · " + tip;
          return (
            <span
              key={group[0]?.id}
              title={tip}
              className={cn(
                "h-2 min-w-0 rounded-[1.5px] motion-safe:transition-colors",
                colors[item.status],
                compact && "h-1 rounded-full"
              )}
            />
          );
        })}
      </span>
    </span>
  );
}
