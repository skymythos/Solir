import { useLayoutEffect, useRef, useCallback } from "react";
import type { DiffHit } from "./diffReview";

function panDistance(event: WheelEvent) {
  if (event.shiftKey && !event.deltaX) return event.deltaY;
  if (!event.shiftKey && Math.abs(event.deltaX) < Math.abs(event.deltaY)) return 0;
  return event.deltaX;
}

function attachTrack(root: HTMLElement, track: HTMLElement) {
  const spacer = track.querySelector<HTMLElement>("div");
  if (!spacer) return;
  const show = () => root.style.setProperty("--diff-shift", -track.scrollLeft + "px");
  const size = () => {
    let overflow = 0;
    for (const item of root.querySelectorAll<HTMLElement>("[data-diff-code]")) {
      const width = item.parentElement?.clientWidth ?? 0;
      overflow = Math.max(overflow, item.offsetWidth - width);
    }
    track.hidden = overflow <= 0;
    spacer.style.width = "calc(100% + " + overflow + "px)";
    if (overflow <= 0) track.scrollLeft = 0;
    show();
  };
  function pan(event: WheelEvent) {
    if (
      track.hidden ||
      event.ctrlKey ||
      (event.target instanceof Node && track.contains(event.target))
    )
      return;
    let delta = panDistance(event);
    if (!delta) return;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
    event.preventDefault();
    track.scrollLeft += delta;
    show();
  }
  size();
  const sync = typeof ResizeObserver === "function" && new ResizeObserver(size);
  if (sync) sync.observe(root);
  const updates = new MutationObserver(size);
  updates.observe(root, { childList: true, subtree: true, characterData: true });
  root.addEventListener("wheel", pan, { passive: false });
  track.addEventListener("scroll", show, { passive: true });
  return () => {
    if (sync) sync.disconnect();
    updates.disconnect();
    root.removeEventListener("wheel", pan);
    track.removeEventListener("scroll", show);
    root.style.removeProperty("--diff-shift");
  };
}

function centerResult(root: HTMLElement, track: HTMLElement | null) {
  const target = root.querySelector<HTMLElement>(
    "[data-active-result=true] [data-current-hit=true]"
  );
  if (!target) return;
  target.scrollIntoView?.({ block: "center", inline: "nearest" });
  if (!track || track.hidden) return;
  const boundary = target.closest("[data-diff-viewport]")?.getBoundingClientRect();
  if (!boundary) return;
  const box = target.getBoundingClientRect();
  if (box.left >= boundary.left && box.right <= boundary.right) return;
  track.scrollLeft += box.left - boundary.left - boundary.width / 3;
}

export function useDiffScroll(active?: DiffHit) {
  const host = useRef<HTMLDivElement>(null);
  const track = useCallback((node: HTMLDivElement | null) => {
    if (node?.parentElement) return attachTrack(node.parentElement, node);
  }, []);
  useLayoutEffect(() => {
    if (host.current && active)
      centerResult(host.current, host.current.querySelector("[data-diff-track]"));
  }, [active]);
  return { host, track };
}
