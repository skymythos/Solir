import {
  createContext,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ArrowDown } from "lucide-react";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";

export const ReadingHistory = createContext(false);
export const DETACH_STICK_BOTTOM_EVENT = "solir:detach-stick-bottom";
export const REATTACH_STICK_BOTTOM_EVENT = "solir:reattach-stick-bottom";

export type ScrollToBlockHandler = (blockId: string, reducedMotion: boolean) => boolean;

const viewportBlockScrollHandlers = new WeakMap<HTMLDivElement, ScrollToBlockHandler>();

export function registerViewportBlockScrollHandler(
  viewport: HTMLDivElement | null,
  handler: ScrollToBlockHandler
): () => void {
  if (!viewport) return () => {};
  viewportBlockScrollHandlers.set(viewport, handler);
  return () => {
    if (viewportBlockScrollHandlers.get(viewport) === handler) {
      viewportBlockScrollHandlers.delete(viewport);
    }
  };
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function findBlockElement(viewport: HTMLDivElement, blockId: string): HTMLElement | null {
  return viewport.querySelector<HTMLElement>(`[data-block-id="${escapeAttrValue(blockId)}"]`);
}

function resolveScrollBehavior(reducedMotion: boolean): ScrollBehavior {
  if (reducedMotion) return "auto";
  return "smooth";
}

export function scrollViewportToBlock(
  viewport: HTMLDivElement | null,
  blockId: string,
  reducedMotion: boolean
): boolean {
  if (!viewport) return false;
  const override = viewportBlockScrollHandlers.get(viewport);
  if (override && override(blockId, reducedMotion)) {
    viewport.dispatchEvent(new Event(DETACH_STICK_BOTTOM_EVENT));
    return true;
  }
  const target = findBlockElement(viewport, blockId);
  if (!target) return false;
  viewport.dispatchEvent(new Event(DETACH_STICK_BOTTOM_EVENT));
  const targetTop = Math.max(
    0,
    target.getBoundingClientRect().top -
      viewport.getBoundingClientRect().top +
      viewport.scrollTop -
      20
  );
  if (typeof viewport.scrollTo === "function") {
    viewport.scrollTo({ top: targetTop, behavior: resolveScrollBehavior(reducedMotion) });
    return true;
  }
  viewport.scrollTop = targetTop;
  return true;
}

function canScrollUp(target: EventTarget): boolean {
  return (
    target instanceof HTMLElement &&
    target.scrollTop > 0 &&
    ["auto", "scroll"].includes(getComputedStyle(target).overflowY)
  );
}

function isScrollableDetached(node: HTMLDivElement): boolean {
  const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
  return gap > 1;
}

function attachAutoScrollObserver(args: {
  readonly node: HTMLDivElement | null;
  readonly viewportRef?: RefObject<HTMLDivElement | null>;
  readonly localRef: RefObject<HTMLDivElement | null>;
  readonly setDetached: (detached: boolean) => void;
}): (() => void) | undefined {
  const { node, viewportRef, localRef, setDetached } = args;
  if (!node) return undefined;
  localRef.current = node;
  if (viewportRef) viewportRef.current = node;
  node.dataset.following = "true";
  let pinnedTop = 0;
  let manual = false;
  const markManual = () => {
    manual = true;
  };
  let pinnedHeight = 0;
  let pinnedClient = 0;
  const sameLayout = () => node.scrollHeight === pinnedHeight && node.clientHeight === pinnedClient;
  const onDetach = () => {
    node.dataset.following = "false";
    setDetached(true);
  };
  const onScroll = () => {
    if (!isScrollableDetached(node)) {
      pinnedTop = node.scrollTop;
      pinnedHeight = node.scrollHeight;
      pinnedClient = node.clientHeight;
      node.dataset.following = "true";
      setDetached(false);
      return;
    }
    if (!sameLayout() || node.scrollTop >= pinnedTop) return;
    if (node.dataset.streaming && !manual) {
      pin();
      return;
    }
    onDetach();
  };
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY >= 0 || event.ctrlKey || node.scrollTop <= 0) return;
    const nested = event.composedPath().find((target) => target === node || canScrollUp(target));
    if (nested === node) onDetach();
  };
  const pin = () => {
    const bottom = Math.max(0, node.scrollHeight - node.clientHeight);
    if (node.dataset.following === "false" && bottom > 0) return;
    if (Math.abs(node.scrollTop - bottom) > 0.5) node.scrollTop = bottom;
    manual = false;
    pinnedTop = node.scrollTop;
    pinnedHeight = node.scrollHeight;
    pinnedClient = node.clientHeight;
    node.dataset.following = "true";
    setDetached(false);
  };
  const onReattach = () => {
    node.dataset.following = "true";
    pinnedTop = 0;
    pin();
  };

  node.addEventListener("pointerdown", markManual);
  node.addEventListener("keydown", markManual);
  node.addEventListener("touchmove", markManual, { passive: true });
  node.addEventListener("wheel", onWheel, { passive: true });
  node.addEventListener("scroll", onScroll, { passive: true });
  node.addEventListener(DETACH_STICK_BOTTOM_EVENT, onDetach);
  node.addEventListener(REATTACH_STICK_BOTTOM_EVENT, onReattach);
  let observer: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(pin);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
  }
  pin();

  return () => {
    delete node.dataset.following;
    observer?.disconnect();
    node.removeEventListener("pointerdown", markManual);
    node.removeEventListener("keydown", markManual);
    node.removeEventListener("touchmove", markManual);
    node.removeEventListener("wheel", onWheel);
    node.removeEventListener("scroll", onScroll);
    node.removeEventListener(DETACH_STICK_BOTTOM_EVENT, onDetach);
    node.removeEventListener(REATTACH_STICK_BOTTOM_EVENT, onReattach);
    if (localRef.current === node) localRef.current = null;
    if (viewportRef && viewportRef.current === node) viewportRef.current = null;
  };
}

export function AutoScrollViewport({
  className,
  viewportRef,
  streaming = false,
  scrollToBlockOverride,
  children,
}: {
  readonly className?: string;
  readonly viewportRef?: RefObject<HTMLDivElement | null>;
  readonly streaming?: boolean;
  readonly scrollToBlockOverride?: ScrollToBlockHandler;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const localRef = useRef<HTMLDivElement | null>(null);
  const [detached, setDetached] = useState(false);

  const refCallback = useCallback(
    (node: HTMLDivElement | null) =>
      attachAutoScrollObserver({ node, viewportRef, localRef, setDetached }),
    [viewportRef]
  );

  useLayoutEffect(() => {
    if (!scrollToBlockOverride) return undefined;
    return registerViewportBlockScrollHandler(localRef.current, scrollToBlockOverride);
  }, [scrollToBlockOverride]);

  useLayoutEffect(() => {
    const viewport = localRef.current;
    if (!streaming && viewport?.dataset.following === "true")
      viewport.dispatchEvent(new Event(REATTACH_STICK_BOTTOM_EVENT));
  }, [streaming]);

  const handleJump = () => {
    localRef.current?.dispatchEvent(new Event(REATTACH_STICK_BOTTOM_EVENT));
  };

  return (
    <div className={cn("relative flex flex-col", className)}>
      <div
        ref={refCallback}
        data-streaming={streaming || undefined}
        data-testid="solir-conversation-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
      >
        <ReadingHistory.Provider value={detached}>{children}</ReadingHistory.Provider>
      </div>
      {detached && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
          <button
            type="button"
            data-testid="solir-jump-to-bottom"
            onClick={handleJump}
            aria-label={t("stream.jumpToBottom")}
            title={t("stream.jumpToBottom")}
            className="pointer-events-auto inline-flex size-8 cursor-pointer items-center justify-center rounded-full border border-border bg-card text-foreground shadow-md transition-transform hover:bg-secondary active:scale-95"
          >
            <ArrowDown className="size-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}
