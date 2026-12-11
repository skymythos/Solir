import type { BrowserPartitionMode, BrowserSlotTab } from "../state/store";

export interface BrowserSlotBridge {
  invoke(request: Record<string, unknown>): Promise<unknown>;
  onEvent(cb: (event: Record<string, unknown>) => void): () => void;
}

interface ElectronWindowWithBrowser {
  readonly solirHost?: unknown;
  readonly solirElectronBridge?: {
    readonly host?: unknown;
    readonly browser?: BrowserSlotBridge;
  };
}

export interface ParsedBrowserResponse {
  readonly ok: boolean;
  readonly error?: string;
  readonly tabs?: readonly BrowserSlotTab[];
  readonly activeTabId?: string | null;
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
  | {
      readonly type: "blocked";
      readonly tabId: string;
      readonly url: string;
      readonly reason: string;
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

export function parseBrowserBridgeResponse(
  raw: unknown,
  existingTabs: readonly BrowserSlotTab[]
): ParsedBrowserResponse {
  if (!isRecord(raw)) return { ok: false, error: "Invalid browser bridge response" };
  const ok = raw.ok === true;
  let error: string | undefined;
  if (typeof raw.error === "string") error = raw.error;
  let tabs: BrowserSlotTab[] | undefined;
  if (Array.isArray(raw.tabs)) {
    tabs = parseTabList(raw.tabs, existingTabs);
  }
  let activeTabId: string | null | undefined;
  if (raw.activeTabId === null || typeof raw.activeTabId === "string") {
    activeTabId = raw.activeTabId;
  }
  return { ok, error, tabs, activeTabId };
}

export function parseBrowserBridgeEvent(raw: unknown): ParsedBrowserEvent | null {
  if (!isRecord(raw) || typeof raw.type !== "string" || typeof raw.tabId !== "string") {
    return null;
  }
  const tabId = raw.tabId;
  if (raw.type === "navigation") {
    return {
      type: "navigation",
      tabId,
      url: readString(raw, "url"),
      canGoBack: readBoolean(raw, "canGoBack"),
      canGoForward: readBoolean(raw, "canGoForward"),
      isLoading: readBoolean(raw, "isLoading"),
    };
  }
  if (raw.type === "title") {
    return { type: "title", tabId, title: readString(raw, "title") };
  }
  if (raw.type === "suspended") {
    return { type: "suspended", tabId, lastUrl: readString(raw, "lastUrl") };
  }
  if (raw.type === "restored") {
    return { type: "restored", tabId, url: readString(raw, "url") };
  }
  if (raw.type === "agentState") {
    return { type: "agentState", tabId, active: readBoolean(raw, "active") };
  }
  if (raw.type === "blocked") {
    return {
      type: "blocked",
      tabId,
      url: readString(raw, "url"),
      reason: readString(raw, "reason", "Navigation blocked"),
    };
  }
  return null;
}
