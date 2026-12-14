import {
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

function isScrollableDetached(node: HTMLDivElement): boolean {
  const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
  return gap >= 96 && node.scrollHeight > node.clientHeight + 96;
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
  let stickToBottom = true;

  const onScroll = () => {
    const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
    stickToBottom = gap < 96;
    setDetached(isScrollableDetached(node));
  };
  const onDetach = () => {
    stickToBottom = false;
    setDetached(isScrollableDetached(node));
  };
  const onReattach = () => {
    stickToBottom = true;
    setDetached(false);
    if (typeof node.scrollTo === "function") {
      node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
      return;
    }
    node.scrollTop = node.scrollHeight;
  };

  node.addEventListener("scroll", onScroll, { passive: true });
  node.addEventListener(DETACH_STICK_BOTTOM_EVENT, onDetach);
  node.addEventListener(REATTACH_STICK_BOTTOM_EVENT, onReattach);
  const observer = new MutationObserver(() => {
    if (stickToBottom) {
      node.scrollTop = node.scrollHeight;
    }
  });
  observer.observe(node, { childList: true, subtree: true, characterData: true });
  node.scrollTop = node.scrollHeight;

  return () => {
    observer.disconnect();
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
  scrollToBlockOverride,
  children,
}: {
  readonly className?: string;
  readonly viewportRef?: RefObject<HTMLDivElement | null>;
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

  const handleJump = () => {
    localRef.current?.dispatchEvent(new Event(REATTACH_STICK_BOTTOM_EVENT));
  };

  return (
    <div className={cn("relative flex flex-col", className)}>
      <div ref={refCallback} className="min-h-0 flex-1 overflow-y-auto">
        {children}
      </div>
      {detached && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center">
          <button
            type="button"
            data-testid="solir-jump-to-bottom"
            onClick={handleJump}
            className="pointer-events-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-card/95 px-3 py-1 text-[11.5px] font-medium text-foreground shadow-sm backdrop-blur-md transition-[background-color,transform] duration-150 hover:bg-card active:scale-95"
          >
            <ArrowDown className="size-3 text-muted-foreground" aria-hidden="true" />
            <span>{t("stream.jumpToBottom")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
