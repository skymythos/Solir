import { useCallback, useState } from "react";
import type { ToolOptions } from "@solir/stave";
import type { DiffFileSummary } from "@solir/protocol";

export function reviewWindow(files: readonly DiffFileSummary[], selection?: string) {
  const large =
    files.length > 1 &&
    (files.length > 100 || files.reduce((sum, file) => sum + file.added + file.deleted, 0) > 5000);
  let path = selection;
  if (large && !path) path = files[0]?.path;
  let visible = files;
  if (path) visible = files.filter((file) => file.path === path);
  const compact =
    visible.length > 1 &&
    (visible.length > 12 ||
      visible.reduce((sum, file) => sum + file.added + file.deleted, 0) > 800);
  return { large, compact, path, visible };
}

export function useReviewLayout(options: ToolOptions) {
  const [pane, resize] = useState<"narrow" | "regular" | "wide">("regular");
  const mode = options.diffMode ?? "auto";
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const sync = () => {
      if (el.clientWidth >= 800) return resize("wide");
      if (el.clientWidth < 510) return resize("narrow");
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
