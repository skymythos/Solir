import type {
  BrowserBoundsRect,
  BrowserPartitionMode,
  BrowserSlotTab,
  ChromeProfileInfo,
} from "../state/store";

export interface BrowserSlotBridge {
  invoke(request: Record<string, unknown>): Promise<unknown>;
  onEvent(cb: (event: Record<string, unknown>) => void): () => void;
  toggleDevTools?(tabId: string): Promise<unknown> | void;
}

interface ElectronWindowWithBrowser {
  readonly solirHost?: unknown;
  readonly solirElectronBridge?: {
    readonly host?: unknown;
    readonly browser?: BrowserSlotBridge;
  };
}

export interface ParsedCookieImportResult {
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly domainsCount: number;
}

export interface ParsedBrowserResponse {
  readonly ok: boolean;
  readonly error?: string;
  readonly tabs?: readonly BrowserSlotTab[];
  readonly activeTabId?: string | null;
  readonly profiles?: readonly ChromeProfileInfo[];
  readonly cookieImport?: ParsedCookieImportResult;
}

export type ParsedBrowserEvent =
  | {
      readonly type: "navigation";
      readonly tabId: string;
      readonly url: string;
      readonly canGoBack: boolean;
      readonly canGoForward: boolean;
      readonly isLoading: boolean;
    }
  | { readonly type: "title"; readonly tabId: string; readonly title: string }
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
  | {
      readonly type: "annotationPicked";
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

export function resolveWindowElectronBrowserBridge(): BrowserSlotBridge | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as ElectronWindowWithBrowser;
  if (win.solirHost !== "electron") return null;
  const bridge = win.solirElectronBridge;
  if (!bridge || bridge.host !== "electron" || !bridge.browser) return null;
  if (typeof bridge.browser.invoke !== "function") return null;
  return bridge.browser;
}

export function toElectronBrowserMode(mode: BrowserPartitionMode): "user" | "preview" {
  if (mode === "sandbox_preview") return "preview";
  return "user";
}

function fromElectronBrowserMode(raw: unknown): BrowserPartitionMode {
  if (raw === "preview" || raw === "sandbox_preview") return "sandbox_preview";
  return "user";
}

function readString(obj: Record<string, unknown>, key: string, fallback = ""): string {
  const val = obj[key];
  if (typeof val === "string") return val;
  return fallback;
}

function readBoolean(obj: Record<string, unknown>, key: string): boolean {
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
    mode: fromElectronBrowserMode(raw.mode),
    url: readString(raw, "url", base.url),
    title: readString(raw, "title", base.title),
    partition: readString(raw, "partition", base.partition),
    suspended: readBoolean(raw, "suspended"),
    agentActive: readBoolean(raw, "agentActive"),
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

function parseChromeProfiles(raw: unknown): ChromeProfileInfo[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ChromeProfileInfo[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = readString(item, "id").trim();
    if (!id) continue;
    const name = readString(item, "name").trim() || id;
    const rawEmail = readString(item, "email").trim();
    let email: string | undefined;
    if (rawEmail) email = rawEmail;
    out.push({ id, name, email });
  }
  return out;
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
    profiles: parseChromeProfiles(raw.profiles),
    cookieImport: parseCookieImport(raw.cookieImport),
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
    tabId,
    url,
    selector,
    tagName: readString(raw, "tagName", "div").trim().toLowerCase(),
    textExcerpt: readString(raw, "textExcerpt").trim(),
    rect: {
      x: Math.round(readFiniteNum(raw.rect, "x")),
      y: Math.round(readFiniteNum(raw.rect, "y")),
      width: Math.max(1, Math.round(readFiniteNum(raw.rect, "width", 1))),
      height: Math.max(1, Math.round(readFiniteNum(raw.rect, "height", 1))),
    },
    thumbnailDataUrl,
  };
}

const BROWSER_EVENT_PARSERS: Readonly<
  Record<string, (tabId: string, raw: Record<string, unknown>) => ParsedBrowserEvent | null>
> = {
  navigation: (tabId, raw) => ({
    type: "navigation",
    tabId,
    url: readString(raw, "url"),
    canGoBack: readBoolean(raw, "canGoBack"),
    canGoForward: readBoolean(raw, "canGoForward"),
    isLoading: readBoolean(raw, "isLoading"),
  }),
  title: (tabId, raw) => ({ type: "title", tabId, title: readString(raw, "title") }),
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
  const parser = BROWSER_EVENT_PARSERS[raw.type];
  if (!parser) return null;
  return parser(raw.tabId, raw);
}
