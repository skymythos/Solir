import { ArrowUpRight, GitBranch, MessageSquare, ShieldAlert, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { ThreadDiffSummaryPill, ThreadStatusBadge } from "./ThreadStatusBadge";
import {
  formatCompactTime,
  formatThreadRuntimeBadge,
  type EnrichedThreadItem,
} from "./threadOverviewModel";

function groupedRowClass(selected: boolean): string {
  if (selected) {
    return "border-primary/60 bg-card ring-1 ring-primary/20";
  }
  return "border-border/80 bg-card/80 hover:border-border-strong hover:bg-card";
}

function GroupedRowActions({
  item,
  onOpen,
  onReviewApproval,
  onMerge,
  onDelete,
}: {
  readonly item: EnrichedThreadItem;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const { t } = useI18n();
  const sess = item.session;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {item.pendingApprovalId && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => onReviewApproval(item.pendingApprovalId!)}
          className="h-7 gap-1 border-amber-500/40 px-2.5 text-xs text-amber-700 hover:bg-amber-500/10 dark:text-amber-300"
        >
          <ShieldAlert className="size-3.5" />
          <span>{t("projectTabs.reviewApproval")}</span>
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        onClick={() => onOpen(sess.id)}
        className="h-7 gap-1 px-2.5 text-xs"
      >
        <span>{t("projectTabs.openThread")}</span>
        <ArrowUpRight className="size-3" />
      </Button>
      {item.isWorktree && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onMerge(sess.id)}
          className="h-7 px-2 text-xs"
        >
          {t("sidebar.mergeThread")}
        </Button>
      )}
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("sidebar.deleteChat")}
        onClick={() => onDelete(sess.id)}
        className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}

function resolveGroupedSubLabel(item: EnrichedThreadItem, directLabel: string): string {
  if (item.isWorktree) {
    return item.branchLabel || item.session.cli;
  }
  return directLabel;
}

export function GroupedThreadRow({
  item,
  selected,
  onSelect,
  onOpen,
  onReviewApproval,
  onMerge,
  onDelete,
}: {
  readonly item: EnrichedThreadItem;
  readonly selected: boolean;
  readonly onSelect: (id: string) => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onMerge: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const { t } = useI18n();
  const sess = item.session;
  return (
    <div
      data-testid={`solir-grouped-row-${sess.id}`}
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors",
        groupedRowClass(selected)
      )}
    >
      <button
        type="button"
        onClick={() => onSelect(sess.id)}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
      >
        {item.isWorktree ? (
          <GitBranch className="size-4 shrink-0 text-primary/80" />
        ) : (
          <MessageSquare className="size-4 shrink-0 text-primary/80" />
        )}
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-sans text-[13.5px] font-medium text-foreground">
              {sess.title}
            </span>
            <ThreadStatusBadge status={item.status} />
            <span className="font-mono text-[10.5px] text-muted-foreground">
              {formatCompactTime(sess.updatedAt)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <span className="truncate">
              {resolveGroupedSubLabel(item, t("projectOverview.modeDirect"))}
            </span>
            <span>·</span>
            <span>{formatThreadRuntimeBadge(sess.cli, sess.model)}</span>
            {(item.hasChanges || item.isWorktree) && (
              <>
                <span>·</span>
                <ThreadDiffSummaryPill item={item} />
              </>
            )}
          </div>
        </div>
      </button>

      <GroupedRowActions
        item={item}
        onOpen={onOpen}
        onReviewApproval={onReviewApproval}
        onMerge={onMerge}
        onDelete={onDelete}
      />
    </div>
  );
}
