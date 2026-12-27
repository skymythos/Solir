import { useState } from "react";
import {
  browserLimits,
  bookmarkUrl,
  type Bookmark,
  type BrowserSlotTab,
  type LibraryEdit,
} from "@solir/stave";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
export type Panel = "history" | "bookmarks" | "downloads" | "extensions" | "sites" | null;
export type Confirmation = "cache" | "history" | "notes" | Bookmark;

export function useLibrary(tab: BrowserSlotTab | null) {
  const dispatch = useDispatch();
  const library = useSlice((s) => s.browserLibrary);
  const [panel, setPanel] = useState<Panel>(null);
  const [folderId, setFolder] = useState("");
  const folder = library.entries.find((item) => item.id === folderId && !item.url)?.id ?? "";
  const [editing, edit] = useState<Bookmark | null>(null);
  const [confirmation, confirm] = useState<Confirmation | null>(null);
  const canonical = bookmarkUrl(tab?.url ?? "");
  const existing = library.entries.find((item) => item.url === canonical);
  const apply = (change: LibraryEdit) => dispatch({ kind: "browser.library", edit: change });
  const openFolder = (id = "") => {
    setFolder(id);
    setPanel("bookmarks");
  };
  function create(isFolder: boolean, parent = folder) {
    const entry = { id: globalThis.crypto.randomUUID(), parent };
    if (isFolder) return edit({ ...entry, name: "", url: null });
    const url = bookmarkUrl(tab?.url ?? "") ?? "";
    edit({ ...entry, name: (tab?.title || url).slice(0, browserLimits.bookmarkChars), url });
  }
  function favorite() {
    if (existing) return edit(existing);
    create(false, "");
  }
  function remove(entry: Bookmark) {
    if (!entry.url && library.entries.some((item) => item.parent === entry.id))
      return confirm(entry);
    apply({ action: "remove", id: entry.id });
  }
  return {
    library,
    existing,
    apply,
    openFolder,
    folder,
    panel,
    setPanel,
    editing,
    edit,
    create,
    favorite,
    remove,
    confirmation,
    confirm,
  };
}
