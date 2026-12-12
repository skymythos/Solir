import type { StorageModule } from "@solir/native-spec";

export const TIMELINE_BOOKMARKS_STORAGE_KEY = "solir.timeline.bookmarks.v1";
export const MAX_BOOKMARKED_SESSIONS = 200;
export const MAX_BOOKMARKS_PER_SESSION = 200;

export type SessionBookmarksMap = Readonly<Record<string, readonly string[]>>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function collectCleanBookmarkIds(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_BOOKMARKS_PER_SESSION) break;
  }
  return out;
}

export function parseSessionBookmarks(raw: string | null): SessionBookmarksMap {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isPlainRecord(parsed)) return {};
  const result: Record<string, readonly string[]> = {};
  let sessionCount = 0;
  for (const [sessionId, list] of Object.entries(parsed)) {
    const trimmedSessionId = sessionId.trim();
    if (!trimmedSessionId) continue;
    const cleanIds = collectCleanBookmarkIds(list);
    if (cleanIds.length === 0) continue;
    result[trimmedSessionId] = cleanIds;
    sessionCount += 1;
    if (sessionCount >= MAX_BOOKMARKED_SESSIONS) break;
  }
  return result;
}

export function serializeSessionBookmarks(map: SessionBookmarksMap): string {
  return JSON.stringify(map);
}

export function persistSessionBookmarks(storage: StorageModule, map: SessionBookmarksMap): void {
  if (Object.keys(map).length === 0) {
    storage.remove(TIMELINE_BOOKMARKS_STORAGE_KEY);
    return;
  }
  storage.setString(TIMELINE_BOOKMARKS_STORAGE_KEY, serializeSessionBookmarks(map));
}

function capSessionEntries(
  map: Record<string, readonly string[]>
): Record<string, readonly string[]> {
  const keys = Object.keys(map);
  if (keys.length <= MAX_BOOKMARKED_SESSIONS) return map;
  const overflow = keys.length - MAX_BOOKMARKED_SESSIONS;
  const next: Record<string, readonly string[]> = {};
  for (const key of keys.slice(overflow)) {
    const entry = map[key];
    if (entry) next[key] = entry;
  }
  return next;
}

export function toggleSessionBookmark(
  map: SessionBookmarksMap,
  sessionId: string,
  blockId: string
): SessionBookmarksMap {
  const current = map[sessionId] ?? [];
  if (current.includes(blockId)) {
    const filtered = current.filter((id) => id !== blockId);
    const next: Record<string, readonly string[]> = { ...map };
    if (filtered.length === 0) {
      delete next[sessionId];
      return next;
    }
    next[sessionId] = filtered;
    return next;
  }
  const appended = [...current, blockId];
  let bounded = appended;
  if (appended.length > MAX_BOOKMARKS_PER_SESSION) {
    bounded = appended.slice(appended.length - MAX_BOOKMARKS_PER_SESSION);
  }
  return capSessionEntries({ ...map, [sessionId]: bounded });
}

export function pruneSessionBookmarks(
  map: SessionBookmarksMap,
  deletedSet: ReadonlySet<string>
): SessionBookmarksMap {
  if (deletedSet.size === 0) return map;
  let changed = false;
  const next: Record<string, readonly string[]> = {};
  for (const [sessionId, ids] of Object.entries(map)) {
    if (deletedSet.has(sessionId)) {
      changed = true;
      continue;
    }
    next[sessionId] = ids;
  }
  if (!changed) return map;
  return next;
}
