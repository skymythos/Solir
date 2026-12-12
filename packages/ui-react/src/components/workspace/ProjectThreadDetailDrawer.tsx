import { useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronUp, Square, Trash2, X } from "lucide-react";
import type { StreamBlock } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { DrawerOverviewTab, DrawerPreviewTab, DrawerWorktreeTab } from "./ProjectThreadDrawerTabs";
import { ThreadStatusBadge } from "./ThreadStatusBadge";
import type { EnrichedThreadItem } from "./threadOverviewModel";

type DrawerTabId = "overview" | "worktree" | "preview";

const EMPTY_BLOCK_IDS: readonly string[] = Object.freeze([]);

function drawerTabClass(active: boolean): string {
  if (active) {
    return "border-b-2 border-primary text-foreground";
  }
  return "border-b-2 border-transparent text-muted-foreground hover:text-foreground";
}

function resolveGoalSnippet(blocks: readonly StreamBlock[], fallbackTitle: string): string {
  const firstUser = blocks.find((b) => b.role === "user" && b.content.trim().length > 0);
  if (firstUser) return firstUser.content;
  return fallbackTitle;
}

function DrawerNavControls({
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

function DrawerHeader({
  item,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  onOpen,
  onStop,
  onDelete,
}: {
  readonly item: EnrichedThreadItem;
  readonly index: number;
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly onOpen: (id: string) => void;
  readonly onStop: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3 border-b border-border/75 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ThreadStatusBadge status={item.status} />
          <span className="font-mono text-[11px] text-muted-foreground">{item.session.cli}</span>
        </div>
        <DrawerNavControls
          index={index}
          total={total}
          onPrev={onPrev}
          onNext={onNext}
          onClose={onClose}
        />
      </div>

      <h3 className="font-sans text-[15px] font-semibold leading-snug text-foreground">
        {item.session.title}
      </h3>

      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          onClick={() => onOpen(item.session.id)}
          className="h-7 gap-1 px-2.5 text-xs"
        >
          <span>{t("projectOverview.openInTab")}</span>
          <ArrowUpRight className="size-3.5" />
        </Button>
        {item.isRunning && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => onStop(item.session.id)}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Square className="size-3" />
            <span>{t("projectOverview.stopThread")}</span>
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("sidebar.deleteChat")}
          onClick={() => onDelete(item.session.id)}
          className="ml-auto h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

function DrawerSubTabBar({
  tab,
  onSelect,
}: {
  readonly tab: DrawerTabId;
  readonly onSelect: (next: DrawerTabId) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-4 border-b border-border/75 px-4">
      <button
        type="button"
        onClick={() => onSelect("overview")}
        className={cn(
          "cursor-pointer py-2 text-xs font-medium transition-colors",
          drawerTabClass(tab === "overview")
        )}
      >
        {t("projectOverview.drawerTabOverview")}
      </button>
      <button
        type="button"
        onClick={() => onSelect("worktree")}
        className={cn(
          "cursor-pointer py-2 text-xs font-medium transition-colors",
          drawerTabClass(tab === "worktree")
        )}
      >
        {t("projectOverview.drawerTabWorktree")}
      </button>
      <button
        type="button"
        onClick={() => onSelect("preview")}
        className={cn(
          "cursor-pointer py-2 text-xs font-medium transition-colors",
          drawerTabClass(tab === "preview")
        )}
      >
        {t("projectOverview.drawerTabPreview")}
      </button>
    </div>
  );
}

export function ProjectThreadDetailDrawer({
  item,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  onOpen,
  onReviewApproval,
  onStop,
  onMerge,
  onDelete,
}: {
  readonly item: EnrichedThreadItem;
  readonly index: number;
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly onOpen: (id: string) => void;
  readonly onReviewApproval: (approvalId: string) => void;
  readonly onStop: (id: string) => void;
  readonly onMerge: (id: string) => void;
  readonly onDelete: (id: string) => void;
}) {
  const [tab, setTab] = useState<DrawerTabId>("overview");
  const blockIds = useSlice((s) => s.blockIdsBySession[item.session.id] ?? EMPTY_BLOCK_IDS);
  const blocksById = useSlice((s) => s.blocksById);
  const blocks: StreamBlock[] = [];
  for (const id of blockIds) {
    const blk = blocksById[id];
    if (blk) blocks.push(blk);
  }
  const goalText = resolveGoalSnippet(blocks, item.session.title);

  return (
    <aside
      data-testid="solir-thread-detail-drawer"
      className="flex min-h-0 w-[340px] shrink-0 flex-col border-l border-border/80 bg-card/90 xl:w-[390px]"
    >
      <DrawerHeader
        item={item}
        index={index}
        total={total}
        onPrev={onPrev}
        onNext={onNext}
        onClose={onClose}
        onOpen={onOpen}
        onStop={onStop}
        onDelete={onDelete}
      />
      <DrawerSubTabBar tab={tab} onSelect={setTab} />
      <ScrollArea className="min-h-0 flex-1">
        <div className="p-4 pb-24">
          {tab === "overview" && (
            <DrawerOverviewTab
              item={item}
              goalText={goalText}
              onReviewApproval={onReviewApproval}
            />
          )}
          {tab === "worktree" && <DrawerWorktreeTab item={item} onMerge={onMerge} />}
          {tab === "preview" && (
            <DrawerPreviewTab blocks={blocks} onOpen={() => onOpen(item.session.id)} />
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
