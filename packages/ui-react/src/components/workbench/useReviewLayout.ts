import { useCallback, useState } from "react";
import type { ToolOptions } from "@solir/stave";
import type { DiffFileSummary } from "@solir/protocol";

const largeFileCount = 100;
const largeChangeCount = 5000;
const visibleFileCount = 12;
const visibleChangeCount = 800;
const wideViewport = 800;
const narrowViewport = 510;

export function reviewWindow(files: readonly DiffFileSummary[], selection?: string) {
  const large =
    files.length > 1 &&
    (files.length > largeFileCount ||
      files.reduce((sum, file) => sum + file.added + file.deleted, 0) > largeChangeCount);
  let path = selection;
  if (large && !path) path = files[0]?.path;
  let visible = files;
  if (path) visible = files.filter((file) => file.path === path);
  const compact =
    visible.length > 1 &&
    (visible.length > visibleFileCount ||
      visible.reduce((sum, file) => sum + file.added + file.deleted, 0) > visibleChangeCount);
  return { large, compact, path, visible };
}

export function useReviewLayout(options: ToolOptions) {
  const [pane, resize] = useState<"narrow" | "regular" | "wide">("regular");
  const mode = options.diffMode ?? "auto";
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const sync = () => {
      if (el.clientWidth >= wideViewport) return resize("wide");
      if (el.clientWidth < narrowViewport) return resize("narrow");
      resize("regular");
    };
    sync();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return {
    measure,
    mode,
    narrow: pane === "narrow",
    split: mode === "split" || (mode === "auto" && pane === "wide"),
  };
}
