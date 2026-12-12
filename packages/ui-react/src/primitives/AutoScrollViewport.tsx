import { useCallback, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/utils";

export const DETACH_STICK_BOTTOM_EVENT = "solir:detach-stick-bottom";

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

function attachAutoScrollObserver(
  node: HTMLDivElement | null,
  viewportRef?: RefObject<HTMLDivElement | null>
): (() => void) | undefined {
  if (!node) return undefined;
  if (viewportRef) {
    viewportRef.current = node;
  }
  let stickToBottom = true;

  const onScroll = () => {
    const gap = node.scrollHeight - node.scrollTop - node.clientHeight;
    stickToBottom = gap < 96;
  };
  const onDetach = () => {
    stickToBottom = false;
  };

  node.addEventListener("scroll", onScroll, { passive: true });
  node.addEventListener(DETACH_STICK_BOTTOM_EVENT, onDetach);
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
    if (viewportRef && viewportRef.current === node) {
      viewportRef.current = null;
    }
  };
}

export function AutoScrollViewport({
  className,
  viewportRef,
  children,
}: {
  className?: string;
  viewportRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const refCallback = useCallback(
    (node: HTMLDivElement | null) => attachAutoScrollObserver(node, viewportRef),
    [viewportRef]
  );

  return (
    <div ref={refCallback} className={cn("overflow-y-auto", className)}>
      {children}
    </div>
  );
}
