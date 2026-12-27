import { browserLimits, isWebScheme } from "./browser";
export type Bookmark = { id: string; name: string; url: string | null; parent: string };
export type LibraryEdit =
  | { action: "bar"; enabled: boolean }
  | { action: "save"; entry: Bookmark }
  | { action: "move"; id: string; parent: string; before: string }
  | { action: "remove"; id: string }
  | { action: "forget"; url: string };

export function bookmarkUrl(raw: string) {
  if (raw.length > browserLimits.urlChars) return;
  try {
    const url = new URL(raw);
    if (url.username || url.password || !isWebScheme(url.protocol)) return;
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
  if (title && title.length <= browserLimits.bookmarkChars) return title;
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
