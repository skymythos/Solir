import { useState } from "react";
import { ChevronDown, ChevronRight, MessageSquare } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { ScrollArea } from "../ui/primitives";
import { GroupedThreadRow } from "./ProjectThreadsGroupedRow";
import { COLUMN_META } from "./ThreadStatusBadge";
import {
  groupThreadsByColumn,
  KANBAN_COLUMNS,
  type EnrichedThreadItem,
  type KanbanColumnId,
  type ThreadFilterCategory,
} from "./threadOverviewModel";

function GroupedStatusBucket({
  label,
  dotClass,
  items,
  selectedId,
  onSelect,
  onOpen,
  onReviewApproval,
  onMerge,
  onDelete,
}: {
  readonly label: string;
  readonly dotClass: string;
  readonly items: readonly EnrichedThreadItem[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <section className="space-y-2">
      <button
        type="button"
        onClick={() => setCollapsed((prev) => !prev)}
        className="flex cursor-pointer items-center gap-2 rounded-lg px-1 py-1 text-left text-xs font-semibold text-foreground hover:bg-secondary/50"
      >
        {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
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
              onSelect={onSelect}
              onOpen={onOpen}
              onReviewApproval={onReviewApproval}
              onMerge={onMerge}
              onDelete={onDelete}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function resolveVisibleBuckets(
  items: readonly EnrichedThreadItem[],
  activeFilter: ThreadFilterCategory
): readonly KanbanColumnId[] {
  if (activeFilter === "all") {
    const grouped = groupThreadsByColumn(items);
    return KANBAN_COLUMNS.filter((col) => grouped[col].length > 0);
  }
  return KANBAN_COLUMNS.filter((col) => col === activeFilter);
}

export function ProjectThreadsGroupedList({
  items,
  totalCount,
  activeFilter,
  selectedId,
  onSelect,
  onOpen,
  onReviewApproval,
  onMerge,
  onDelete,
}: {
  readonly items: readonly EnrichedThreadItem[];
  readonly totalCount: number;
  readonly activeFilter: ThreadFilterCategory;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const { t } = useI18n();

  if (totalCount === 0 && activeFilter !== "archived") {
    return (
      <div className="p-6">
        <div className="mx-auto max-w-lg rounded-2xl border border-dashed border-border bg-card/55 p-8 text-center">
          <MessageSquare className="mx-auto mb-2 size-5 text-muted-foreground" />
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("projectTabs.emptyThreads")}
          </p>
        </div>
      </div>
    );
  }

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
  const buckets = resolveVisibleBuckets(items, activeFilter);

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div data-testid="solir-tasks-grouped-list" className="space-y-5 p-4 pb-24">
        {activeFilter === "archived" ? (
          <GroupedStatusBucket
            label={t("projectOverview.filterArchived")}
            dotClass="bg-muted-foreground/60"
            items={items}
            selectedId={selectedId}
            onSelect={onSelect}
            onOpen={onOpen}
            onReviewApproval={onReviewApproval}
            onMerge={onMerge}
            onDelete={onDelete}
          />
        ) : (
          buckets.map((colId) => {
            const meta = COLUMN_META[colId];
            return (
              <GroupedStatusBucket
                key={colId}
                label={t(meta.labelKey)}
                dotClass={meta.dotClass}
                items={grouped[colId]}
                selectedId={selectedId}
                onSelect={onSelect}
                onOpen={onOpen}
                onReviewApproval={onReviewApproval}
                onMerge={onMerge}
                onDelete={onDelete}
              />
            );
          })
        )}
      </div>
    </ScrollArea>
  );
}
