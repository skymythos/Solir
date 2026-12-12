import { ArrowUpRight, GitBranch, MessageSquare, ShieldAlert } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { COLUMN_META, ThreadDiffSummaryPill, ThreadStatusBadge } from "./ThreadStatusBadge";
import {
  formatCompactTime,
  groupThreadsByColumn,
  KANBAN_COLUMNS,
  type EnrichedThreadItem,
  type KanbanColumnId,
  type ThreadFilterCategory,
} from "./threadOverviewModel";

function cardRingClass(selected: boolean): string {
  if (selected) {
    return "border-primary/65 bg-card ring-1 ring-primary/25 shadow-xs";
  }
  return "border-border/80 bg-card/85 hover:border-border-strong hover:bg-card";
}

function KanbanThreadCard({
  item,
  selected,
  onSelect,
  onOpen,
  onReviewApproval,
  onMerge,
}: {
  readonly item: EnrichedThreadItem;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
}) {
  const { t } = useI18n();
  const sess = item.session;

  return (
    <article
      data-testid={`solir-kanban-card-${sess.id}`}
      className={cn("rounded-xl border p-3 transition-all", cardRingClass(selected))}
    >
      <button
        type="button"
        onClick={() => onSelect(sess.id)}
        className="w-full cursor-pointer space-y-2 text-left"
      >
        <div className="flex items-center justify-between gap-2">
          <ThreadStatusBadge status={item.status} />
          <span className="shrink-0 font-mono text-[10.5px] text-muted-foreground">
            {formatCompactTime(sess.updatedAt)}
          </span>
        </div>

        <h3 className="line-clamp-2 font-sans text-[13px] font-semibold leading-snug text-foreground">
          {sess.title}
        </h3>

        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          {item.isWorktree ? (
            <>
              <GitBranch className="size-3 shrink-0 text-primary/75" />
              <span className="max-w-[140px] truncate">{item.branchLabel || sess.cli}</span>
            </>
          ) : (
            <>
              <MessageSquare className="size-3 shrink-0 text-primary/75" />
              <span>{t("projectOverview.modeDirect")}</span>
            </>
          )}
          <span>·</span>
          <span>{sess.cli}</span>
        </div>

        {(item.hasChanges || item.isWorktree) && (
          <div className="pt-0.5">
            <ThreadDiffSummaryPill item={item} />
          </div>
        )}
      </button>

      <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-border/50 pt-2">
        {item.pendingApprovalId && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onReviewApproval(item.pendingApprovalId!)}
            className="h-6.5 gap-1 border-amber-500/40 px-2 text-[11.5px] text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
          >
            <ShieldAlert className="size-3" />
            <span>{t("projectTabs.reviewApproval")}</span>
          </Button>
        )}
        {item.isWorktree && item.hasChanges && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onMerge(sess.id)}
            className="h-6.5 px-2 text-[11.5px]"
          >
            {t("sidebar.mergeThread")}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          onClick={() => onOpen(sess.id)}
          className="h-6.5 gap-1 px-2 text-[11.5px]"
        >
          <span>{t("projectTabs.openThread")}</span>
          <ArrowUpRight className="size-3" />
        </Button>
      </div>
    </article>
  );
}

function KanbanColumnPanel({
  columnId,
  items,
  selectedId,
  onSelect,
  onOpen,
  onReviewApproval,
  onMerge,
}: {
  readonly columnId: KanbanColumnId;
  readonly items: readonly EnrichedThreadItem[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
}) {
  const { t } = useI18n();
  const meta = COLUMN_META[columnId];

  return (
    <section
      data-testid={`solir-kanban-col-${columnId}`}
      className="flex min-h-[220px] flex-col rounded-2xl border border-border/70 bg-secondary/25 p-2.5"
    >
      <header className="mb-2.5 flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn("size-2 shrink-0 rounded-full", meta.dotClass)} />
          <span className="truncate font-sans text-xs font-semibold text-foreground">
            {t(meta.labelKey)}
          </span>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[10.5px] leading-none",
            meta.badgeClass
          )}
        >
          {items.length}
        </span>
      </header>

      <div className="flex flex-1 flex-col gap-2.5">
        {items.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-border/70 bg-card/30 px-3 py-6 text-center text-[11.5px] text-muted-foreground">
            {t("projectOverview.emptyColumn")}
          </div>
        ) : (
          items.map((item) => (
            <KanbanThreadCard
              key={item.session.id}
              item={item}
              selected={selectedId === item.session.id}
              onSelect={onSelect}
              onOpen={onOpen}
              onReviewApproval={onReviewApproval}
              onMerge={onMerge}
            />
          ))
        )}
      </div>
    </section>
  );
}

export function ProjectThreadsKanbanBoard({
  items,
  totalCount,
  activeFilter,
  selectedId,
  onSelect,
  onOpen,
  onReviewApproval,
  onMerge,
}: {
  readonly items: readonly EnrichedThreadItem[];
  readonly totalCount: number;
  readonly activeFilter: ThreadFilterCategory;
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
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

  if (activeFilter === "archived") {
    return (
      <ScrollArea className="min-h-0 flex-1">
        <div data-testid="solir-tasks-kanban-board" className="p-4 pb-24">
          {items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border bg-card/55 p-8 text-center text-xs text-muted-foreground">
              {t("projectOverview.emptyFiltered")}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              {items.map((item) => (
                <KanbanThreadCard
                  key={item.session.id}
                  item={item}
                  selected={selectedId === item.session.id}
                  onSelect={onSelect}
                  onOpen={onOpen}
                  onReviewApproval={onReviewApproval}
                  onMerge={onMerge}
                />
              ))}
            </div>
          )}
        </div>
      </ScrollArea>
    );
  }

  const grouped = groupThreadsByColumn(items);

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div
        data-testid="solir-tasks-kanban-board"
        className="grid grid-cols-1 gap-3.5 p-4 pb-24 md:grid-cols-2 xl:grid-cols-4"
      >
        {KANBAN_COLUMNS.map((colId) => (
          <KanbanColumnPanel
            key={colId}
            columnId={colId}
            items={grouped[colId]}
            selectedId={selectedId}
            onSelect={onSelect}
            onOpen={onOpen}
            onReviewApproval={onReviewApproval}
            onMerge={onMerge}
          />
        ))}
      </div>
    </ScrollArea>
  );
}
