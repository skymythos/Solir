import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { useVirtualizer, type Rect, type Virtualizer } from "@tanstack/react-virtual";
import { cn } from "../lib/utils";
import {
  DETACH_STICK_BOTTOM_EVENT,
  registerViewportBlockScrollHandler,
} from "./AutoScrollViewport";

export interface VirtualizedMessageListProps<T> {
  readonly items: readonly T[];
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly getItemKey: (item: T) => string;
  readonly getItemBlockIds: (item: T) => readonly string[];
  readonly renderItem: (item: T) => ReactNode;
  readonly footer?: ReactNode;
  readonly estimatedItemHeight?: number;
  readonly overscan?: number;
  readonly gapPx?: number;
  readonly className?: string;
}

const DEFAULT_ESTIMATED_HEIGHT_PX = 96;
const DEFAULT_OVERSCAN = 6;
const DEFAULT_GAP_PX = 16;

function readViewportRect(el: HTMLDivElement | null): Rect {
  if (!el) return { width: 0, height: 0 };
  const width = Math.max(el.clientWidth, Math.round(el.getBoundingClientRect().width));
  const height = Math.max(el.clientHeight, Math.round(el.getBoundingClientRect().height));
  return { width, height };
}

function observeViewportRect(
  instance: Virtualizer<HTMLDivElement, HTMLDivElement>,
  cb: (rect: Rect) => void
): (() => void) | undefined {
  const el = instance.scrollElement;
  if (!el) return undefined;
  const emit = () => cb(readViewportRect(el));
  emit();
  if (typeof ResizeObserver !== "function") return undefined;
  const observer = new ResizeObserver(emit);
  observer.observe(el);
  return () => observer.disconnect();
}

function scrollViewportOffset(
  offset: number,
  options: { readonly adjustments?: number; readonly behavior?: ScrollBehavior },
  instance: Virtualizer<HTMLDivElement, HTMLDivElement>
): void {
  const el = instance.scrollElement;
  if (!el) return;
  if (options.adjustments && el.dataset.following === "true") return;
  const top = Math.max(0, offset + (options.adjustments ?? 0));
  if (typeof el.scrollTo === "function") {
    el.scrollTo({ top, behavior: options.behavior });
    return;
  }
  el.scrollTop = top;
  el.dispatchEvent(new Event("scroll"));
}

function resolveVirtualScrollBehavior(reducedMotion: boolean): "auto" | "smooth" {
  if (reducedMotion) return "auto";
  return "smooth";
}

function findItemIndexByBlockId<T>(
  items: readonly T[],
  getItemBlockIds: (item: T) => readonly string[],
  blockId: string
): number {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    if (getItemBlockIds(item).includes(blockId)) return i;
  }
  return -1;
}

function useMountedViewport(viewportRef: RefObject<HTMLDivElement | null>): {
  readonly scrollElement: HTMLDivElement | null;
  readonly viewportHeight: number | null;
} {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);

  useEffect(() => {
    const el = viewportRef.current;
    setScrollElement(el);
    const sync = () => setViewportHeight(readViewportRect(el).height);
    sync();
    if (!el || typeof ResizeObserver !== "function") return undefined;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewportRef]);

  return { scrollElement, viewportHeight };
}

function useVirtualScrollRegistration<T>(args: {
  readonly scrollElement: HTMLDivElement | null;
  readonly viewportHeight: number | null;
  readonly items: readonly T[];
  readonly getItemBlockIds: (item: T) => readonly string[];
  readonly scrollToIndex: Virtualizer<HTMLDivElement, HTMLDivElement>["scrollToIndex"];
}): void {
  const { scrollElement, viewportHeight, items, getItemBlockIds, scrollToIndex } = args;
  useEffect(() => {
    if (!scrollElement || (viewportHeight ?? 0) <= 0) return undefined;
    return registerViewportBlockScrollHandler(scrollElement, (blockId, reducedMotion) => {
      const idx = findItemIndexByBlockId(items, getItemBlockIds, blockId);
      if (idx < 0) return false;
      scrollElement.dispatchEvent(new Event(DETACH_STICK_BOTTOM_EVENT));
      scrollToIndex(idx, {
        align: "start",
        behavior: resolveVirtualScrollBehavior(reducedMotion),
      });
      return true;
    });
  }, [scrollElement, viewportHeight, items, getItemBlockIds, scrollToIndex]);
}

function FallbackMessageRows<T>({
  items,
  getItemKey,
  renderItem,
  footer,
  className,
}: Pick<
  VirtualizedMessageListProps<T>,
  "items" | "getItemKey" | "renderItem" | "footer" | "className"
>) {
  return (
    <div
      data-testid="solir-virtualized-message-list"
      data-virtualized="false"
      className={cn("space-y-4", className)}
    >
      {items.map((item) => (
        <div key={getItemKey(item)}>{renderItem(item)}</div>
      ))}
      {footer}
    </div>
  );
}

export function VirtualizedMessageList<T>({
  items,
  viewportRef,
  getItemKey,
  getItemBlockIds,
  renderItem,
  footer,
  estimatedItemHeight = DEFAULT_ESTIMATED_HEIGHT_PX,
  overscan = DEFAULT_OVERSCAN,
  gapPx = DEFAULT_GAP_PX,
  className,
}: VirtualizedMessageListProps<T>) {
  "use no memo";
  const { scrollElement, viewportHeight } = useMountedViewport(viewportRef);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: items.length,
    anchorTo: "end",
    getScrollElement: () => scrollElement,
    estimateSize: () => estimatedItemHeight,
    overscan,
    gap: gapPx,
    useFlushSync: false,
    observeElementRect: observeViewportRect,
    scrollToFn: scrollViewportOffset,
    getItemKey: (index) => {
      const item = items[index];
      if (!item) return index;
      return getItemKey(item);
    },
  });

  useVirtualScrollRegistration({
    scrollElement,
    viewportHeight,
    items,
    getItemBlockIds,
    scrollToIndex: virtualizer.scrollToIndex,
  });

  if (viewportHeight === null) {
    return (
      <div
        data-testid="solir-virtualized-message-list"
        data-virtualized="pending"
        className={className}
      />
    );
  }

  if (viewportHeight <= 0) {
    return (
      <FallbackMessageRows
        items={items}
        getItemKey={getItemKey}
        renderItem={renderItem}
        footer={footer}
        className={className}
      />
    );
  }

  const virtualItems = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();

  return (
    <div data-testid="solir-virtualized-message-list" data-virtualized="true" className={className}>
      <div className="relative w-full" style={{ height: `${totalSize}px` }}>
        {virtualItems.map((virtualRow) => {
          const item = items[virtualRow.index];
          if (!item) return null;
          return (
            <div
              key={virtualRow.key}
              data-index={virtualRow.index}
              ref={virtualizer.measureElement}
              className="absolute top-0 left-0 w-full"
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              {renderItem(item)}
            </div>
          );
        })}
      </div>
      {footer && <div className="mt-4">{footer}</div>}
    </div>
  );
}
