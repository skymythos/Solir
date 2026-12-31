import type { ThreadGroupProps, ThreadViewProps } from "./threadViewProps";
import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { ScrollArea } from "../ui/primitives";
import { GroupedThreadRow } from "./ProjectThreadsGroupedRow";
import { COLUMN_META } from "../ui/ThreadStatusBadge";
import { groupThreadsByColumn, KANBAN_COLUMNS } from "../../lib/threadOverviewModel";

function GroupedStatusBucket({
  label,
  dotClass,
  items,
  selectedId,
  ...actions
}: ThreadGroupProps & { readonly label: string; readonly dotClass: string }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <section className="space-y-2">
      <button
        type="button"
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-left text-xs font-semibold text-foreground hover:bg-secondary/50"
      >
        {collapsed && <ChevronRight className="size-3.5" />}
        {!collapsed && <ChevronDown className="size-3.5" />}
        <span className={cn("size-2 rounded-full", dotClass)} />
        <span>{label}</span>
        <span className="rounded-full bg-secondary px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-foreground">
          {items.length}
        </span>
      </button>
      {!collapsed && (
        <div className="space-y-2">
          {items.map((item) => (
            <GroupedThreadRow
              key={item.session.id}
              item={item}
              selected={selectedId === item.session.id}
              {...actions}
            />
          ))}
        </div>
      )}
    </section>
  );
}

export function ProjectThreadsGroupedList({
  items,
  activeFilter,
  selectedId,
  ...actions
}: ThreadViewProps) {
  const { t } = useI18n();

  if (items.length === 0) {
    return (
      <div className="p-6">
        <div
          data-testid="solir-tasks-grouped-list"
          className="mx-auto max-w-lg rounded-2xl border border-dashed border-border bg-card/55 p-8 text-center text-xs text-muted-foreground"
        >
          {t("projectOverview.emptyFiltered")}
        </div>
      </div>
    );
  }

  const grouped = groupThreadsByColumn(items);
  const buckets = KANBAN_COLUMNS.filter((column) => {
    if (activeFilter === "all") return grouped[column].length > 0;
    return column === activeFilter;
  });

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div data-testid="solir-tasks-grouped-list" className="space-y-5 p-4 pb-24">
        {activeFilter === "archived" && (
          <GroupedStatusBucket
            label={t("projectOverview.filterArchived")}
            dotClass="bg-muted-foreground/60"
            items={items}
            selectedId={selectedId}
            {...actions}
          />
        )}
        {activeFilter !== "archived" &&
          buckets.map((colId) => {
            const meta = COLUMN_META[colId];
            return (
              <GroupedStatusBucket
                key={colId}
                label={t(meta.labelKey)}
                dotClass={meta.dotClass}
                items={grouped[colId]}
                selectedId={selectedId}
                {...actions}
              />
            );
          })}
      </div>
    </ScrollArea>
  );
}
