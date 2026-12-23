export type Bookmark = { id: string; name: string; url: string | null; parent: string };
export type PageLink = { name: string; url: string };
export type Library = {
  readonly bar: boolean;
  readonly entries: readonly Bookmark[];
  readonly history: readonly PageLink[];
};
export type LibraryEdit =
  | { action: "bar"; enabled: boolean }
  | { action: "save"; entry: Bookmark }
  | { action: "move"; id: string; parent: string; before: string }
  | { action: "remove"; id: string }
  | { action: "forget"; url: string };

export const EMPTY_LIBRARY: Library = { bar: false, entries: [], history: [] };
export const LIBRARY_STORAGE_KEY = "browser-bookmarks-v1";

export function bookmarkUrl(raw: string) {
  if (raw.length > 4096) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password || !["https:", "http:"].includes(url.protocol)) return;
    return url.href;
  } catch {
    return;
  }
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_-]{0,80}$/i.test(value);
}

function bookmarkName(name: unknown) {
  if (typeof name !== "string") return;
  const title = name.trim();
  if (title && title.length <= 256) return title;
}

export function parseBookmark(value: unknown): Bookmark | undefined {
  if (!value || typeof value !== "object") return;
  const { id, name, parent, url } = value as Record<string, unknown>;
  const title = bookmarkName(name);
  if (!identifier(id) || !id || !identifier(parent) || !title) return;
  const entry = { id, name: title, parent };
  if (url === null) return { ...entry, url };
  const link = typeof url === "string" && bookmarkUrl(url);
  if (link) return { ...entry, url: link };
}

function validTree(entries: readonly Bookmark[]) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  if (byId.size !== entries.length || byId.size > 1000) return false;
  for (const { parent } of entries) {
    if (!validParent(byId, parent)) return false;
  }
  return true;
}

function validParent(entries: ReadonlyMap<string, Bookmark>, id: string) {
  let depth = 0;
  while (id) {
    const item = entries.get(id);
    if (!item || item.url !== null || ++depth > 16) return false;
    id = item.parent;
  }
  return true;
}

export function parseLibrary(raw: string | null): Library {
  if (!raw || raw.length > 5000000) return EMPTY_LIBRARY;
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== "object") return EMPTY_LIBRARY;
    const { bar, entries } = data as Record<string, unknown>;
    if (!Array.isArray(entries) || entries.length > 1000) return EMPTY_LIBRARY;
    const valid = entries.map(parseBookmark).filter((item): item is Bookmark => Boolean(item));
    if (!validTree(valid)) return EMPTY_LIBRARY;
    return { bar: bar === true, entries: valid, history: [] };
  } catch {
    return EMPTY_LIBRARY;
  }
}

function replaceEntry(entries: readonly Bookmark[], entry: Bookmark, before?: string) {
  const index = entries.findIndex((item) => item.id === entry.id);
  const rest = entries.filter((item) => item.id !== entry.id);
  let target = rest.length;
  if (index >= 0 && before === undefined) target = index;
  if (before) target = rest.findIndex((item) => item.id === before && item.parent === entry.parent);
  if (target < 0) return;
  rest.splice(target, 0, entry);
  if (validTree(rest)) return rest;
}

export function descendantOf(entries: readonly Bookmark[], item: Bookmark, id: string) {
  let p: Bookmark | undefined = item;
  while (p) {
    if (p.id === id) return true;
    if (!p.parent) return false;
    const parent: string = p.parent;
    p = entries.find((candidate) => candidate.id === parent);
  }
  return false;
}

export function updateLibrary(library: Library, edit: LibraryEdit): Library | undefined {
  const { entries, history } = library;
  switch (edit.action) {
    case "bar":
      return { ...library, bar: edit.enabled };
    case "forget":
      return { ...library, history: history.filter((item) => edit.url && item.url !== edit.url) };
    case "remove": {
      const target = entries.find((item) => item.id === edit.id);
      if (!target) return;
      const children = entries
        .filter((item) => item.parent === target.id)
        .map((item) => ({ ...item, parent: target.parent }));
      const rest = entries.filter((item) => item.parent !== target.id);
      rest.splice(rest.indexOf(target), 1, ...children);
      return { ...library, entries: rest };
    }
    case "save": {
      const next = replaceEntry(entries, edit.entry);
      if (next) return { ...library, entries: next };
      return;
    }
    case "move": {
      const existing = entries.find((item) => item.id === edit.id);
      if (!existing) return;
      const next = replaceEntry(entries, { ...existing, parent: edit.parent }, edit.before);
      if (next) return { ...library, entries: next };
      return;
    }
  }
}

function pageLink(raw: string, title: string): PageLink | undefined {
  const href = bookmarkUrl(raw);
  if (!href) return;
  const parsed = new URL(href);
  const url = parsed.origin + parsed.pathname;
  const name = title.trim().slice(0, 256);
  let label = name;
  if (!label || label.includes("?") || label.includes("#")) label = parsed.hostname;
  return { url, name: label };
}

export function rememberVisit(library: Library, raw: string, title: string): Library {
  const entry = pageLink(raw, title);
  if (!entry) return library;
  const previous = library.history.filter((item) => item.url !== entry.url);
  const history = [entry, ...previous].slice(0, 100);
  return { ...library, history };
}

export function updateVisitTitle(library: Library, raw: string, title: string): Library {
  const entry = pageLink(raw, title);
  if (!entry) return library;
  const index = library.history.findIndex((item) => item.url === entry.url);
  if (index < 0 || library.history[index]?.name === entry.name) return library;
  return { ...library, history: library.history.with(index, entry) };
}
