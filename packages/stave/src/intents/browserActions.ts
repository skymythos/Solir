import { bookmarkUrl, parseBookmark, type LibraryEdit } from "../state/browserLibrary";

const SIMPLE = [
  "stopLoading",
  "reloadFromOrigin",
  "clearFind",
  "focus",
  "copyScreenshot",
  "clearCache",
  "pauseMedia",
  "resumeMedia",
  "hideMarkers",
  "showMarkers",
  "peekOriginal",
  "endPeek",
] as const;
export type BrowserPageAction =
  | { action: (typeof SIMPLE)[number] }
  | { action: "print" | "openExternal"; url: string }
  | { action: "zoom"; factor: number }
  | { action: "find"; query: string; backwards: boolean; sensitive: boolean; requestId: string };

function object(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  return raw as Record<string, unknown>;
}

function find(data: Record<string, unknown>): BrowserPageAction | undefined {
  const { requestId, query, backwards, sensitive } = data;
  if (typeof requestId !== "string" || !requestId || requestId.length > 64) return;
  if (typeof query !== "string" || !query || query.length > 1024) return;
  if (typeof sensitive !== "boolean" || typeof backwards !== "boolean") return;
  return { action: "find", requestId, query, backwards, sensitive };
}

function documentAction({ action, url }: Record<string, unknown>): BrowserPageAction | undefined {
  if (action !== "print" && action !== "openExternal") return;
  if (typeof url !== "string" || !bookmarkUrl(url)) return;
  return { action, url };
}

export function parsePageAction(raw: unknown): BrowserPageAction | undefined {
  const data = object(raw);
  if (!data) return;
  const action = SIMPLE.find((item) => item === data.action);
  if (action) return { action };
  if (data.action === "find") return find(data);
  const { factor } = data;
  if (data.action === "zoom" && typeof factor === "number" && factor >= 0.25 && factor <= 4)
    return { action: "zoom", factor };
  return documentAction(data);
}

function move(data: Record<string, unknown>): LibraryEdit | undefined {
  const { id, before, parent } = data;
  if (typeof id !== "string" || typeof before !== "string" || typeof parent !== "string") return;
  if (id && id !== before) return { action: "move", id, before, parent };
}
function save(entryData: unknown): LibraryEdit | undefined {
  const entry = parseBookmark(entryData);
  if (entry) return { action: "save", entry };
}
export function parseLibraryEdit(raw: unknown): LibraryEdit | undefined {
  const data = object(raw);
  if (!data) return;
  const { enabled, url, id, action } = data;
  if (action === "move") return move(data);
  if (action === "bar" && typeof enabled === "boolean") return { action, enabled };
  if (action === "remove" && typeof id === "string") return { action, id };
  if (action === "forget" && typeof url === "string") return { action, url };
  if (action !== "save") return;
  return save(data.entry);
}
