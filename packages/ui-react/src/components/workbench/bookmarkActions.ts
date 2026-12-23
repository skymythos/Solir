import type { DragEvent } from "react";
import type { Bookmark } from "@solir/stave";
import type { BrowserSurface } from "./useBrowserSurface";

const mime = "application/x-solir-bookmark";

const dragOver = (event: DragEvent) => {
  if (event.dataTransfer.types.includes(mime)) event.preventDefault();
};

export function dropProps(m: BrowserSurface, parent: string, before = "") {
  const drop = (event: DragEvent) => {
    const id = event.dataTransfer.getData(mime);
    if (!id) return;
    event.stopPropagation();
    event.preventDefault();
    m.apply({ action: "move", id, parent, before });
  };
  return { onDragOver: dragOver, onDrop: drop };
}
export function rowProps(m: BrowserSurface, item: Bookmark) {
  let target = dropProps(m, item.parent, item.id);
  if (!item.url) target = dropProps(m, item.id);
  return {
    ...target,
    draggable: true,
    onDragStart: (event: DragEvent) => event.dataTransfer.setData(mime, item.id),
  };
}
export function launch(m: BrowserSurface, item: Bookmark, newTab = false) {
  if (item.url) return m.open(item.url, newTab);
  m.openFolder(item.id);
}
