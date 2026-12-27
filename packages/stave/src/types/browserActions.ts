import { browserLimits } from "./browser";
import { simpleBrowserActions, type BrowserPageAction } from "@solir/native-spec";
export type { BrowserPageAction } from "@solir/native-spec";
import { bookmarkUrl, parseBookmark, type LibraryEdit } from "./bookmarks";

const pageAction = {
  print: "print",
  openExternal: "openExternal",
  find: "find",
  zoom: "zoom",
} as const;
const libraryAction = {
  move: "move",
  bar: "bar",
  remove: "remove",
  forget: "forget",
  save: "save",
} as const;

function object(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  return raw as Record<string, unknown>;
}

function find(data: Record<string, unknown>): BrowserPageAction | undefined {
  const { requestId, query, backwards, sensitive } = data;
  if (typeof requestId !== "string" || !requestId || requestId.length > browserLimits.requestChars)
    return;
  if (typeof query !== "string" || !query || query.length > browserLimits.queryChars) return;
  if (typeof sensitive !== "boolean" || typeof backwards !== "boolean") return;
  return { action: "find", requestId, query, backwards, sensitive };
}

function documentAction({ action, url }: Record<string, unknown>): BrowserPageAction | undefined {
  if (action !== pageAction.print && action !== pageAction.openExternal) return;
  if (typeof url !== "string" || !bookmarkUrl(url)) return;
  return { action, url };
}

export function parsePageAction(raw: unknown): BrowserPageAction | undefined {
  const data = object(raw);
  if (!data) return;
  const action = simpleBrowserActions.find((item) => item === data.action);
  if (action) return { action };
  if (data.action === pageAction.find) return find(data);
  const { factor } = data;
  if (
    data.action === pageAction.zoom &&
    typeof factor === "number" &&
    factor >= browserLimits.minimumZoom &&
    factor <= browserLimits.maximumZoom
  )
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
  if (action === libraryAction.move) return move(data);
  if (action === libraryAction.bar && typeof enabled === "boolean") return { action, enabled };
  if (action === libraryAction.remove && typeof id === "string") return { action, id };
  if (action === libraryAction.forget && typeof url === "string") return { action, url };
  if (action !== libraryAction.save) return;
  return save(data.entry);
}
