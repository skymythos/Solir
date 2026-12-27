import { failedLoad, findResult, type PageLoadEvent, type PageFindEvent } from "./browserPage";
import { parseBrowserStyle, type BrowserStyle } from "./browserStyle";
import type { BrowserBoundsRect, BrowserPartitionMode } from "./browser";
import type { BrowserSlotTab } from "./browserPage";

const maximumTabTitle = 512;

interface ParsedCookieImportResult {
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly domainsCount: number;
}

interface ParsedBrowserResponse {
  readonly ok: boolean;
  readonly error?: string;
  readonly tabs?: readonly BrowserSlotTab[];
  readonly activeTabId?: string | null;
  readonly cookieImport?: ParsedCookieImportResult;
}

export type ParsedBrowserEvent =
  | PageLoadEvent
  | PageFindEvent
  | { readonly type: "screenshot"; readonly tabId: string; readonly success: boolean }
  | { readonly type: "documentFailed"; readonly tabId: string }
  | { readonly type: "cacheCleared"; readonly tabId: string }
  | {
      readonly type: "navigation";
      readonly title: string;
      readonly agentNavigation: boolean;
      readonly tabId: string;
      readonly url: string;
      readonly canGoBack: boolean;
      readonly canGoForward: boolean;
      readonly isLoading: boolean;
    }
  | { readonly type: "title"; readonly tabId: string; readonly title: string; readonly url: string }
  | { readonly type: "suspended"; readonly tabId: string; readonly lastUrl: string }
  | { readonly type: "restored"; readonly tabId: string; readonly url: string }
  | { readonly type: "agentState"; readonly tabId: string; readonly active: boolean }
  | { readonly type: "snapshot"; readonly tabId: string; readonly dataUrl: string | null }
  | {
      readonly type: "blocked";
      readonly tabId: string;
      readonly url: string;
      readonly reason: string;
    }
  | { readonly type: "pickerPaused"; readonly tabId: string; readonly paused: boolean }
  | { readonly type: "exitPicker"; readonly tabId: string }
  | {
      readonly index: number;
      readonly area?: BrowserBoundsRect;
      readonly type: "annotationPicked";
      readonly basis?: BrowserStyle;
      readonly adjusting: boolean;
      readonly tabId: string;
      readonly url: string;
      readonly selector: string;
      readonly tagName: string;
      readonly textExcerpt: string;
      readonly rect: BrowserBoundsRect;
      readonly thumbnailDataUrl?: string;
    };

const EMPTY_TAB_BASE: Omit<BrowserSlotTab, "tabId" | "mode"> = {
  url: "",
  title: "",
  partition: "persist:solir-browser",
  canGoBack: false,
  canGoForward: false,
  isLoading: false,
  suspended: false,
  agentActive: false,
};

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

export function toHostBrowserMode(mode: BrowserPartitionMode): "user" | "preview" {
  if (mode === "sandbox_preview") return "preview";
  return "user";
}

function fromHostBrowserMode(raw: unknown): BrowserPartitionMode {
  if (raw === "preview" || raw === "sandbox_preview") return "sandbox_preview";
  return "user";
}

function readString(obj: Record<string, unknown>, key: string, fallback = ""): string {
  const val = obj[key];
  if (typeof val === "string") return val;
  return fallback;
}

function readBoolean(obj: Record<string, unknown>, key: string, fallback = false): boolean {
  if (typeof obj[key] !== "boolean") return fallback;
  return obj[key] === true;
}

function parseTabSummary(
  raw: unknown,
  existingById: ReadonlyMap<string, BrowserSlotTab>
): BrowserSlotTab | null {
  if (!isRecord(raw)) return null;
  const tabId = readString(raw, "tabId");
  if (!tabId) return null;
  const base = existingById.get(tabId) ?? EMPTY_TAB_BASE;
  return {
    ...base,
    tabId,
    webKit: readBoolean(raw, "webKit"),
    zoom: readFiniteNum(raw, "zoom", base.zoom ?? 1),
    mediaPaused: readBoolean(raw, "mediaPaused"),
    canGoBack: readBoolean(raw, "canGoBack", base.canGoBack),
    canGoForward: readBoolean(raw, "canGoForward", base.canGoForward),
    isLoading: readBoolean(raw, "isLoading", base.isLoading),
    mode: fromHostBrowserMode(raw.mode),
    url: readString(raw, "url", base.url),
    title: readString(raw, "title", base.title),
    partition: readString(raw, "partition", base.partition),
    suspended: readBoolean(raw, "suspended"),
    agentActive: readBoolean(raw, "agentActive"),
    agentNavigation: readBoolean(raw, "agentNavigation"),
  };
}

function parseTabList(
  rawTabs: readonly unknown[],
  existingTabs: readonly BrowserSlotTab[]
): BrowserSlotTab[] {
  const existingById = new Map(existingTabs.map((t) => [t.tabId, t]));
  const out: BrowserSlotTab[] = [];
  for (const item of rawTabs) {
    const parsed = parseTabSummary(item, existingById);
    if (parsed) out.push(parsed);
  }
  return out;
}

function readFiniteNum(obj: Record<string, unknown>, key: string, fallback = 0): number {
  const val = obj[key];
  if (typeof val === "number" && Number.isFinite(val)) return val;
  return fallback;
}

function parseCookieImport(raw: unknown): ParsedCookieImportResult | undefined {
  if (!isRecord(raw)) return undefined;
  return {
    importedCount: Math.max(0, Math.round(readFiniteNum(raw, "importedCount"))),
    skippedCount: Math.max(0, Math.round(readFiniteNum(raw, "skippedCount"))),
    domainsCount: Math.max(0, Math.round(readFiniteNum(raw, "domainsCount"))),
  };
}

export function parseBrowserBridgeResponse(
  raw: unknown,
  existingTabs: readonly BrowserSlotTab[]
): ParsedBrowserResponse {
  if (!isRecord(raw)) return { ok: false, error: "Invalid browser bridge response" };
  const ok = raw.ok === true;
  let error: string | undefined;
  if (typeof raw.error === "string") error = raw.error;
  let tabs: BrowserSlotTab[] | undefined;
  if (Array.isArray(raw.tabs)) tabs = parseTabList(raw.tabs, existingTabs);
  let activeTabId: string | null | undefined;
  if (raw.activeTabId === null || typeof raw.activeTabId === "string")
    activeTabId = raw.activeTabId;
  return {
    ok,
    error,
    tabs,
    activeTabId,
    cookieImport: parseCookieImport(raw.cookieImport),
  };
}

function parseRect(raw: Record<string, unknown>): BrowserBoundsRect {
  return {
    x: Math.round(readFiniteNum(raw, "x")),
    y: Math.round(readFiniteNum(raw, "y")),
    width: Math.max(1, Math.round(readFiniteNum(raw, "width", 1))),
    height: Math.max(1, Math.round(readFiniteNum(raw, "height", 1))),
  };
}

function parseAnnotationPickedEvent(
  tabId: string,
  raw: Record<string, unknown>
): ParsedBrowserEvent | null {
  const selector = readString(raw, "selector").trim();
  const url = readString(raw, "url").trim();
  if (!selector || !url || !isRecord(raw.rect)) return null;
  const thumb = readString(raw, "thumbnailDataUrl").trim();
  let thumbnailDataUrl: string | undefined;
  if (thumb) thumbnailDataUrl = thumb;
  return {
    type: "annotationPicked",
    basis: parseBrowserStyle(raw.basis),
    adjusting: raw.adjusting === true,
    tabId,
    url,
    selector,
    tagName: readString(raw, "tagName", "div").trim().toLowerCase(),
    textExcerpt: readString(raw, "textExcerpt").trim(),
    index: readFiniteNum(raw, "index"),
    area: (isRecord(raw.area) && parseRect(raw.area)) || undefined,
    rect: parseRect(raw.rect),
    thumbnailDataUrl,
  };
}

const BROWSER_EVENT_PARSERS: Readonly<
  Record<string, (tabId: string, raw: Record<string, unknown>) => ParsedBrowserEvent | null>
> = {
  loadStarted: (tabId) => ({ type: "load", tabId }),
  loadFailed: failedLoad,
  findResult,
  screenshot: (tabId, raw) => ({ type: "screenshot", tabId, success: readBoolean(raw, "success") }),
  documentFailed: (tabId) => ({ type: "documentFailed", tabId }),
  cacheCleared: (tabId) => ({ type: "cacheCleared", tabId }),
  navigation: (tabId, raw) => ({
    type: "navigation",
    title: readString(raw, "title").slice(0, maximumTabTitle),
    agentNavigation: readBoolean(raw, "agentNavigation"),
    tabId,
    url: readString(raw, "url"),
    canGoBack: readBoolean(raw, "canGoBack"),
    canGoForward: readBoolean(raw, "canGoForward"),
    isLoading: readBoolean(raw, "isLoading"),
  }),
  title: (tabId, raw) => ({
    type: "title",
    tabId,
    title: readString(raw, "title").slice(0, maximumTabTitle),
    url: readString(raw, "url"),
  }),
  suspended: (tabId, raw) => ({ type: "suspended", tabId, lastUrl: readString(raw, "lastUrl") }),
  restored: (tabId, raw) => ({ type: "restored", tabId, url: readString(raw, "url") }),
  agentState: (tabId, raw) => ({ type: "agentState", tabId, active: readBoolean(raw, "active") }),
  snapshot: (tabId, raw) => {
    let dataUrl: string | null = null;
    if (typeof raw.dataUrl === "string" && raw.dataUrl.startsWith("data:image/")) {
      dataUrl = raw.dataUrl;
    }
    return { type: "snapshot", tabId, dataUrl };
  },
  pickerPaused: (tabId, raw) => ({
    type: "pickerPaused",
    tabId,
    paused: readBoolean(raw, "paused"),
  }),
  exitPicker: (tabId) => ({ type: "exitPicker", tabId }),
  annotationPicked: parseAnnotationPickedEvent,
  blocked: (tabId, raw) => ({
    type: "blocked",
    tabId,
    url: readString(raw, "url"),
    reason: readString(raw, "reason", "Navigation blocked"),
  }),
};

export function parseBrowserBridgeEvent(raw: unknown): ParsedBrowserEvent | null {
  if (!isRecord(raw) || typeof raw.type !== "string" || typeof raw.tabId !== "string") {
    return null;
  }
  if (!Object.hasOwn(BROWSER_EVENT_PARSERS, raw.type)) return null;
  const parser = BROWSER_EVENT_PARSERS[raw.type];
  if (!parser) return null;
  return parser(raw.tabId, raw);
}
