import { Bookmark } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  timelineExcerptLength,
  computeFisheyeTickStyle,
  stripInlineMarkdown,
  type TimelineTurnItem,
} from "../../lib/conversationTimeline";
import { useBlock } from "../../primitives/StaveContext";

function SubscribedPreviewBody({
  blockId,
  fallback,
}: {
  readonly blockId: string;
  readonly fallback: string | null;
}) {
  const block = useBlock(blockId);
  let text = fallback ?? "";
  if (block) {
    const live = stripInlineMarkdown(block.content, timelineExcerptLength);
    if (live) {
      text = live;
    }
  }
  if (!text) return null;
  return (
    <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">
      {text}
    </p>
  );
}

function LiveTurnPreviewBody({
  blockId,
  fallback,
}: {
  readonly blockId: string | null;
  readonly fallback: string | null;
}) {
  if (blockId) {
    return <SubscribedPreviewBody blockId={blockId} fallback={fallback} />;
  }
  if (!fallback) return null;
  return (
    <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-muted-foreground">
      {fallback}
    </p>
  );
}

function resolveBookmarkLabelKey(
  isBookmarked: boolean
): "timeline.removeBookmark" | "timeline.addBookmark" {
  if (isBookmarked) return "timeline.removeBookmark";
  return "timeline.addBookmark";
}

function resolveBookmarkButtonClass(isBookmarked: boolean): string {
  if (isBookmarked) {
    return "mt-0.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--warn)] transition-colors hover:bg-accent";
  }
  return "mt-0.5 inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
}

function resolveBookmarkIconClass(isBookmarked: boolean): string {
  if (isBookmarked) return "size-4 fill-current";
  return "size-4";
}

function resolveFilterLabelKey(
  bookmarksOnly: boolean
): "timeline.showAllTurns" | "timeline.filterBookmarks" {
  if (bookmarksOnly) return "timeline.showAllTurns";
  return "timeline.filterBookmarks";
}

function resolveFilterButtonClass(bookmarksOnly: boolean): string {
  if (bookmarksOnly) {
    return "mb-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border-strong bg-accent text-[var(--warn)] transition-colors";
  }
  return "mb-1.5 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";
}

function resolveTickBarClass(isCurrent: boolean, isFocal: boolean): string {
  if (isCurrent || isFocal) {
    return "solir-timeline-tick block rounded-full bg-foreground";
  }
  return "solir-timeline-tick block rounded-full bg-muted-foreground";
}

function resolveAriaCurrent(isCurrent: boolean): "location" | undefined {
  if (isCurrent) return "location";
  return undefined;
}

export function TimelineFilterToggle({
  bookmarksOnly,
  onToggle,
}: {
  readonly bookmarksOnly: boolean;
  readonly onToggle: () => void;
}) {
  const { t } = useI18n();
  const filterLabel = t(resolveFilterLabelKey(bookmarksOnly));
  return (
    <button
      type="button"
      data-testid="solir-timeline-filter-btn"
      aria-pressed={bookmarksOnly}
      aria-label={filterLabel}
      title={filterLabel}
      onClick={onToggle}
      className={resolveFilterButtonClass(bookmarksOnly)}
    >
      <Bookmark className="size-3.5 fill-current" aria-hidden="true" />
    </button>
  );
}

export function TimelineTickButton({
  turn,
  index,
  focalPosition,
  isCurrent,
  isBookmarked,
  onActivate,
  onJump,
  onEscape,
}: {
  readonly turn: TimelineTurnItem;
  readonly index: number;
  readonly focalPosition: number | null;
  readonly isCurrent: boolean;
  readonly isBookmarked: boolean;
  readonly onActivate: (index: number) => void;
  readonly onJump: (blockId: string) => void;
  readonly onEscape: () => void;
}) {
  const { t } = useI18n();
  const tickStyle = computeFisheyeTickStyle({ index, focalPosition, isCurrent, isBookmarked });
  const turnTitle = turn.promptTitle || t("timeline.untitledTurn", { index: turn.index + 1 });
  const turnAria = t("timeline.turnAria", { index: turn.index + 1, title: turnTitle });

  return (
    <button
      type="button"
      data-testid="solir-timeline-tick"
      data-turn-block-id={turn.anchorBlockId}
      data-bookmarked={String(isBookmarked)}
      aria-current={resolveAriaCurrent(isCurrent)}
      aria-label={turnAria}
      onPointerEnter={() => onActivate(index)}
      onFocus={() => onActivate(index)}
      onClick={() => onJump(turn.anchorBlockId)}
      onKeyDown={(event) => {
        if (event.key === "Escape") onEscape();
      }}
      className="flex h-[10px] w-8 shrink-0 cursor-pointer items-center focus:outline-none"
    >
      <span
        className={resolveTickBarClass(isCurrent, tickStyle.isFocal)}
        style={{ width: `${tickStyle.widthPx}px`, opacity: tickStyle.opacity }}
      />
      {isBookmarked && (
        <span aria-hidden="true" className="ml-1 size-1 shrink-0 rounded-full bg-[var(--warn)]" />
      )}
    </button>
  );
}

export function TimelinePreviewCard({
  turn,
  topPx,
  isBookmarked,
  onJump,
  onToggleBookmark,
  onEscape,
}: {
  readonly turn: TimelineTurnItem;
  readonly topPx: number;
  readonly isBookmarked: boolean;
  readonly onJump: (blockId: string) => void;
  readonly onToggleBookmark: (blockId: string) => void;
  readonly onEscape: () => void;
}) {
  const { t } = useI18n();
  const displayTitle = turn.promptTitle || t("timeline.untitledTurn", { index: turn.index + 1 });
  const bookmarkLabel = t(resolveBookmarkLabelKey(isBookmarked));

  return (
    <div
      role="tooltip"
      data-testid="solir-timeline-preview-card"
      style={{ transform: `translateY(${topPx}px)` }}
      className="solir-timeline-card pointer-events-auto absolute top-0 left-full z-30 ml-2.5 w-[312px] rounded-2xl px-4 py-3.5 text-left"
    >
      <div aria-hidden="true" className="absolute top-0 -left-3 h-full w-3" />
      <div className="flex items-start justify-between gap-2.5">
        <button
          type="button"
          onClick={() => onJump(turn.anchorBlockId)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onEscape();
          }}
          className="min-w-0 flex-1 cursor-pointer text-left focus:outline-none"
        >
          <div className="line-clamp-2 text-[13.5px] leading-snug font-semibold text-foreground">
            {displayTitle}
          </div>
          {turn.subtitle && (
            <div className="mt-1.5 truncate text-[12.5px] leading-snug text-muted-foreground/95">
              {turn.subtitle}
            </div>
          )}
          <LiveTurnPreviewBody blockId={turn.previewBlockId} fallback={turn.previewFallback} />
        </button>
        <button
          type="button"
          data-testid="solir-timeline-bookmark-btn"
          aria-pressed={isBookmarked}
          aria-label={bookmarkLabel}
          title={bookmarkLabel}
          onClick={(event) => {
            event.stopPropagation();
            onToggleBookmark(turn.anchorBlockId);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") onEscape();
          }}
          className={resolveBookmarkButtonClass(isBookmarked)}
        >
          <Bookmark className={resolveBookmarkIconClass(isBookmarked)} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
