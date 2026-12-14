import { ArrowUpRight, ChevronDown, ChevronUp, FolderGit2, ShieldAlert, X } from "lucide-react";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useBlock } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ThreadDiffSummaryPill } from "./ThreadStatusBadge";
import {
  formatCompactTime,
  formatThreadRuntimeBadge,
  type EnrichedThreadItem,
} from "./threadOverviewModel";

export function DrawerNavControls({
  index,
  total,
  onPrev,
  onNext,
  onClose,
}: {
  readonly index: number;
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
}) {
  const { t } = useI18n();
  const positionLabel = `${index + 1} / ${total}`;
  return (
    <div className="flex items-center gap-1">
      <span className="mr-1 font-mono text-[11px] text-muted-foreground">{positionLabel}</span>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("projectOverview.drawerPrevAria")}
        disabled={total <= 1}
        onClick={onPrev}
        className="h-6 w-6 p-0"
      >
        <ChevronUp className="size-3.5" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("projectOverview.drawerNextAria")}
        disabled={total <= 1}
        onClick={onNext}
        className="h-6 w-6 p-0"
      >
        <ChevronDown className="size-3.5" />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        aria-label={t("projectOverview.drawerCloseAria")}
        onClick={onClose}
        className="h-6 w-6 p-0"
      >
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

function MetadataRow({
  label,
  value,
  mono = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 text-xs">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span
        className={cn(
          "min-w-0 text-right break-all text-foreground",
          mono && "font-mono text-[11px]"
        )}
      >
        {value}
      </span>
    </div>
  );
}

export function DrawerOverviewTab({
  item,
  goalText,
  onReviewApproval,
}: {
  readonly item: EnrichedThreadItem;
  readonly goalText: string;
  readonly onReviewApproval: (approvalId: string) => void;
}) {
  const { t } = useI18n();
  const sess = item.session;
  let isolationLabel = t("projectOverview.modeDirect");
  if (item.isWorktree) {
    isolationLabel = t("projectOverview.modeWorktree");
  }

  return (
    <div className="space-y-4">
      {item.pendingApprovalId && (
        <div className="space-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
          <div className="flex items-center gap-1.5 font-semibold text-amber-700 dark:text-amber-300">
            <ShieldAlert className="size-3.5 shrink-0" />
            <span>{item.pendingApprovalTitle ?? t("projectTabs.statusWaitingApproval")}</span>
          </div>
          <p className="text-foreground/85">{t("projectOverview.drawerApprovalHint")}</p>
          <Button
            size="sm"
            onClick={() => onReviewApproval(item.pendingApprovalId!)}
            className="h-7 px-2.5 text-xs"
          >
            {t("projectTabs.reviewApproval")}
          </Button>
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold text-muted-foreground">
          {t("projectOverview.drawerGoal")}
        </div>
        <div className="rounded-xl border border-border/75 bg-secondary/35 p-3 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">
          {goalText}
        </div>
      </div>

      <div className="space-y-1">
        <div className="text-[11px] font-semibold text-muted-foreground">
          {t("projectOverview.drawerMetaTitle")}
        </div>
        <div className="divide-y divide-border/50 rounded-xl border border-border/75 bg-background/50 px-3 py-1">
          <MetadataRow label={t("projectOverview.drawerFieldId")} value={sess.id} mono />
          {item.branchLabel && (
            <MetadataRow
              label={t("projectOverview.drawerFieldBranch")}
              value={item.branchLabel}
              mono
            />
          )}
          <MetadataRow
            label={t("projectOverview.drawerFieldCli")}
            value={formatThreadRuntimeBadge(sess.cli, sess.model, sess.effort)}
            mono
          />
          <MetadataRow label={t("projectOverview.drawerFieldMode")} value={isolationLabel} />
          <MetadataRow
            label={t("projectOverview.drawerFieldUpdated")}
            value={formatCompactTime(sess.updatedAt)}
            mono
          />
          {(item.isWorktree || item.hasChanges) && (
            <div className="flex items-center justify-between gap-3 py-1.5 text-xs">
              <span className="shrink-0 text-muted-foreground">
                {t("projectOverview.drawerFieldChanges")}
              </span>
              <ThreadDiffSummaryPill item={item} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function DrawerWorktreeTab({
  item,
  onMerge,
}: {
  readonly item: EnrichedThreadItem;
  readonly onMerge: (id: string) => void;
}) {
  const { t } = useI18n();
  const sess = item.session;
  const worktreePath = sess.worktreePath ?? item.telemetry?.worktreePath ?? "";

  if (!item.isWorktree) {
    return (
      <div className="rounded-xl border border-dashed border-border/75 bg-secondary/25 p-4 text-center text-xs leading-relaxed text-muted-foreground">
        {t("projectOverview.drawerDirectModeNote")}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="divide-y divide-border/50 rounded-xl border border-border/75 bg-background/50 px-3 py-1">
        <MetadataRow label={t("projectOverview.drawerFieldBranch")} value={item.branchLabel} mono />
        {worktreePath && (
          <MetadataRow label={t("projectOverview.drawerWorktreePath")} value={worktreePath} mono />
        )}
        <div className="flex items-center justify-between gap-3 py-1.5 text-xs">
          <span className="shrink-0 text-muted-foreground">
            {t("projectOverview.drawerFieldChanges")}
          </span>
          <ThreadDiffSummaryPill item={item} />
        </div>
      </div>

      {!item.hasChanges && (
        <div className="rounded-xl border border-dashed border-border/75 bg-secondary/25 p-4 text-center text-xs text-muted-foreground">
          {t("projectOverview.drawerCleanWorktree")}
        </div>
      )}

      <Button
        size="sm"
        variant="outline"
        onClick={() => onMerge(sess.id)}
        className="h-8 w-full gap-1.5 text-xs"
      >
        <FolderGit2 className="size-3.5" />
        <span>{t("sidebar.mergeThread")}</span>
      </Button>
    </div>
  );
}

function DrawerPreviewBlockRow({ blockId }: { readonly blockId: string }) {
  const blk = useBlock(blockId);
  if (!blk || blk.content.trim().length === 0) return null;
  return (
    <div className="space-y-1 rounded-xl border border-border/70 bg-secondary/35 p-2.5 text-xs">
      <div className="font-mono text-[10px] uppercase text-muted-foreground">{blk.role}</div>
      <p className="line-clamp-6 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed text-foreground">
        {blk.content}
      </p>
    </div>
  );
}

export function DrawerPreviewTab({
  blockIds,
  onOpen,
}: {
  readonly blockIds: readonly string[];
  readonly onOpen: () => void;
}) {
  const { t } = useI18n();
  const recentIds = blockIds.slice(-4);

  if (recentIds.length === 0) {
    return (
      <div className="space-y-3 rounded-xl border border-dashed border-border/75 bg-secondary/25 p-5 text-center">
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t("projectOverview.drawerPreviewEmpty")}
        </p>
        <Button size="sm" variant="outline" onClick={onOpen} className="h-7 gap-1 px-2.5 text-xs">
          <span>{t("projectOverview.openInTab")}</span>
          <ArrowUpRight className="size-3" />
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2.5">
      {recentIds.map((id) => (
        <DrawerPreviewBlockRow key={id} blockId={id} />
      ))}
    </div>
  );
}
