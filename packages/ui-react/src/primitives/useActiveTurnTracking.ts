import { useEffect, useState, type RefObject } from "react";
import { findBlockElement } from "./AutoScrollViewport";

const bottomTolerance = 24;
const maximumOffset = 120;
const minimumOffset = 48;

function resolveActiveAnchorBlockId(
  viewport: HTMLDivElement,
  anchorBlockIds: readonly string[]
): string | null {
  if (anchorBlockIds.length === 0) return null;
  const remaining = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
  if (viewport.scrollHeight > viewport.clientHeight && remaining < bottomTolerance) {
    return anchorBlockIds[anchorBlockIds.length - 1] ?? null;
  }
  const anchorLine =
    viewport.getBoundingClientRect().top +
    Math.min(maximumOffset, Math.max(minimumOffset, viewport.clientHeight * 0.28));
  let current: string | null = anchorBlockIds[0] ?? null;
  for (const blockId of anchorBlockIds) {
    const el = findBlockElement(viewport, blockId);
    if (!el) continue;
    if (el.getBoundingClientRect().top <= anchorLine) {
      current = blockId;
    }
  }
  return current;
}

export function useActiveTurnTracking(
  viewportRef: RefObject<HTMLDivElement | null>,
  anchorBlockIds: readonly string[]
): string | null {
  const [activeId, setActiveId] = useState<string | null>(() => anchorBlockIds[0] ?? null);
  const anchorKey = anchorBlockIds.join("\u0000");

  useEffect(() => {
    let ids: string[] = [];
    if (anchorKey) {
      ids = anchorKey.split("\u0000");
    }
    const viewport = viewportRef.current;
    if (!viewport || ids.length === 0) {
      setActiveId(ids[0] ?? null);
      return undefined;
    }

    let rafId = 0;
    const syncActive = () => {
      rafId = 0;
      const next = resolveActiveAnchorBlockId(viewport, ids);
      setActiveId((prev) => {
        if (prev === next) return prev;
        return next;
      });
    };

    const scheduleSync = () => {
      if (rafId !== 0) return;
      rafId = requestAnimationFrame(syncActive);
    };

    syncActive();
    viewport.addEventListener("scroll", scheduleSync, { passive: true });
    return () => {
      viewport.removeEventListener("scroll", scheduleSync);
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
      }
    };
  }, [viewportRef, anchorKey]);

  return activeId;
}
