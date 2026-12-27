import { useRef, useState, type PointerEvent, type RefObject } from "react";
import { useI18n } from "../../i18n";
import {
  buildConversationTurns,
  computeHoveredIndexFromOffset,
  computePreviewCardTop,
  TIMELINE_TICK_PITCH_PX,
  type TimelineTurnItem,
} from "../../lib/conversationTimeline";
import { scrollViewportToBlock } from "../../primitives/AutoScrollViewport";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";
import { useActiveTurnTracking } from "../../primitives/useActiveTurnTracking";
import {
  TimelineFilterToggle,
  TimelinePreviewCard,
  TimelineTickButton,
} from "./TimelinePreviewCard";

const minimumRailHeight = 240;

const EMPTY_BOOKMARKS: readonly string[] = Object.freeze([]);
const ESTIMATED_CARD_HEIGHT_PX = 126;

function resolveHoveredTurn(
  turns: readonly TimelineTurnItem[],
  hoveredIndex: number | null
): TimelineTurnItem | null {
  if (hoveredIndex === null) return null;
  return turns[hoveredIndex] ?? null;
}

function resolveCardTopPx(
  hoveredIndex: number | null,
  railHeight: number,
  turnCount: number
): number {
  if (hoveredIndex === null) return 8;
  const containerHeight = Math.max(
    railHeight,
    turnCount * TIMELINE_TICK_PITCH_PX + 12,
    minimumRailHeight
  );
  const tickCenterY = 6 + hoveredIndex * TIMELINE_TICK_PITCH_PX + TIMELINE_TICK_PITCH_PX / 2;
  return computePreviewCardTop({
    tickCenterY,
    containerHeight,
    cardEstimatedHeight: ESTIMATED_CARD_HEIGHT_PX,
  });
}

function filterVisibleTurns(
  allTurns: readonly TimelineTurnItem[],
  bookmarkedSet: ReadonlySet<string>,
  bookmarksOnly: boolean
): { readonly visibleTurns: readonly TimelineTurnItem[]; readonly hasBookmarks: boolean } {
  const bookmarkedTurns = allTurns.filter((turn) => bookmarkedSet.has(turn.anchorBlockId));
  const hasBookmarks = bookmarkedTurns.length > 0;
  if (bookmarksOnly && hasBookmarks) {
    return { visibleTurns: bookmarkedTurns, hasBookmarks };
  }
  return { visibleTurns: allTurns, hasBookmarks };
}

function TimelineInteractiveTrack({
  visibleTurns,
  activeAnchorBlockId,
  bookmarkedSet,
  onJump,
  onToggleBookmark,
  railRef,
}: {
  readonly visibleTurns: readonly TimelineTurnItem[];
  readonly activeAnchorBlockId: string | null;
  readonly bookmarkedSet: ReadonlySet<string>;
  readonly onJump: (blockId: string) => void;
  readonly onToggleBookmark: (blockId: string) => void;
  readonly railRef: RefObject<HTMLElement | null>;
}) {
  const { t } = useI18n();
  const trackRef = useRef<HTMLElement | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [focalPosition, setFocalPosition] = useState<number | null>(null);
  const [railHeight, setRailHeight] = useState<number>(320);

  const clearHover = () => {
    setHoveredIndex(null);
    setFocalPosition(null);
  };

  const syncRailHeight = () => {
    const measured = railRef.current?.clientHeight ?? 0;
    if (measured > 0) setRailHeight(measured);
  };

  const activateTick = (index: number) => {
    syncRailHeight();
    setHoveredIndex(index);
    setFocalPosition(index);
  };

  const handleTrackPointerMove = (event: PointerEvent<HTMLElement>) => {
    const track = trackRef.current;
    if (!track || visibleTurns.length === 0) return;
    const rect = track.getBoundingClientRect();
    if (rect.height <= 0) return;
    syncRailHeight();
    const localY = event.clientY - rect.top - 6;
    const rawPos = localY / TIMELINE_TICK_PITCH_PX;
    setFocalPosition(Math.max(0, Math.min(visibleTurns.length - 1, rawPos)));
    setHoveredIndex(
      computeHoveredIndexFromOffset(localY, TIMELINE_TICK_PITCH_PX, visibleTurns.length)
    );
  };

  const hoveredTurn = resolveHoveredTurn(visibleTurns, hoveredIndex);
  const cardTopPx = resolveCardTopPx(hoveredIndex, railHeight, visibleTurns.length);

  return (
    <div className="relative flex items-start" onPointerLeave={clearHover}>
      <nav
        ref={trackRef}
        aria-label={t("timeline.navAria")}
        onPointerMove={handleTrackPointerMove}
        className="solir-thin-scroll flex max-h-[min(68vh,480px)] flex-col items-start overflow-y-auto py-1.5 pr-2"
      >
        {visibleTurns.map((turn, idx) => (
          <TimelineTickButton
            key={turn.id}
            turn={turn}
            index={idx}
            focalPosition={focalPosition}
            isCurrent={turn.anchorBlockId === activeAnchorBlockId}
            isBookmarked={bookmarkedSet.has(turn.anchorBlockId)}
            onActivate={activateTick}
            onJump={onJump}
            onEscape={clearHover}
          />
        ))}
      </nav>

      {hoveredTurn && (
        <TimelinePreviewCard
          turn={hoveredTurn}
          topPx={cardTopPx}
          isBookmarked={bookmarkedSet.has(hoveredTurn.anchorBlockId)}
          onJump={onJump}
          onToggleBookmark={onToggleBookmark}
          onEscape={clearHover}
        />
      )}
    </div>
  );
}

export function ConversationTimelineRail({
  blockIds,
  viewportRef,
}: {
  readonly blockIds: readonly string[];
  readonly viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const bookmarkedIds = useSlice(
    (s) => s.bookmarkedBlockIdsBySession[s.activeSessionId] ?? EMPTY_BOOKMARKS
  );
  const reducedMotion = useSlice((s) => s.capabilities.prefersReducedMotion);
  const railRef = useRef<HTMLElement | null>(null);
  const [bookmarksOnly, setBookmarksOnly] = useState<boolean>(false);

  const allTurns = buildConversationTurns(blockIds, graph.getState().blocksById);
  const bookmarkedSet = new Set(bookmarkedIds);
  const { visibleTurns, hasBookmarks } = filterVisibleTurns(allTurns, bookmarkedSet, bookmarksOnly);
  const activeAnchorBlockId = useActiveTurnTracking(
    viewportRef,
    visibleTurns.map((turn) => turn.anchorBlockId)
  );

  if (allTurns.length === 0) return null;

  const handleJump = (blockId: string) => {
    scrollViewportToBlock(viewportRef.current, blockId, reducedMotion);
  };

  const handleToggleBookmark = (blockId: string) => {
    void dispatch({ kind: "block.toggleBookmark", sessionId: activeSessionId, blockId });
  };

  return (
    <aside
      ref={railRef}
      data-testid="solir-conversation-timeline"
      className="solir-timeline-rail pointer-events-auto absolute top-1/2 left-2.5 z-20 -translate-y-1/2 flex-col items-start"
    >
      {hasBookmarks && (
        <TimelineFilterToggle
          bookmarksOnly={bookmarksOnly}
          onToggle={() => setBookmarksOnly((prev) => !prev)}
        />
      )}

      <TimelineInteractiveTrack
        visibleTurns={visibleTurns}
        activeAnchorBlockId={activeAnchorBlockId}
        bookmarkedSet={bookmarkedSet}
        onJump={handleJump}
        onToggleBookmark={handleToggleBookmark}
        railRef={railRef}
      />
    </aside>
  );
}
