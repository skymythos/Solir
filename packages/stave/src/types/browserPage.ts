import { browserLimits } from "./browser";
import type { BrowserPartitionMode } from "./browser";
import { bookmarkUrl } from "./bookmarks";

const maximumMatches = 10000;

export interface BrowserSlotTab {
  readonly agentNavigation?: boolean;
  readonly failure?: BrowserFailure;
  readonly pickerPaused?: boolean;
  readonly webKit?: boolean;
  readonly zoom?: number;
  readonly mediaPaused?: boolean;
  readonly find?: {
    ordinal?: FindOrdinal;
    requestId: string;
    status: "pending" | "found" | "miss" | "failed";
  };
  readonly tabId: string;
  readonly mode: BrowserPartitionMode;
  readonly url: string;
  readonly title: string;
  readonly partition: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly isLoading: boolean;
  readonly suspended: boolean;
  readonly agentActive: boolean;
  readonly blockedReason?: string;
  readonly snapshotDataUrl?: string | null;
}

export function agentControlledPage(tab: BrowserSlotTab) {
  return tab.agentActive || tab.agentNavigation === true;
}

export function currentWebDocument(tab: BrowserSlotTab | null | undefined) {
  if (
    !tab?.webKit ||
    tab.mode !== "user" ||
    agentControlledPage(tab) ||
    tab.suspended ||
    tab.failure ||
    tab.isLoading
  )
    return;
  if (bookmarkUrl(tab.url)) return tab.url;
}

const reasons = ["dns", "offline", "refused", "timeout", "certificate", "other"] as const;
export type BrowserFailure = {
  readonly url: string;
  readonly host: string;
  readonly reason: (typeof reasons)[number];
  readonly agent: boolean;
};

export type PageLoadEvent = {
  readonly type: "load";
  readonly tabId: string;
  readonly failure?: BrowserFailure;
};

export function failedLoad(tabId: string, raw: Record<string, unknown>): PageLoadEvent | null {
  const url = typeof raw.url === "string" && bookmarkUrl(raw.url);
  const reason = reasons.find((value) => value === raw.reason);
  if (!url || !reason) return null;
  return {
    type: "load",
    tabId,
    failure: { url, reason, host: new URL(url).host, agent: raw.agent === true },
  };
}

export type FindOrdinal = { readonly active: number; readonly total: number };
export type PageFindEvent = {
  readonly type: "findResult";
  readonly tabId: string;
  readonly requestId: string;
  readonly matched: boolean;
  readonly ordinal?: FindOrdinal;
};

function findOrdinal({ active, total, matched }: Record<string, unknown>): FindOrdinal | undefined {
  if (matched !== true || typeof active !== "number" || typeof total !== "number") return;
  if (
    !Number.isInteger(active) ||
    !Number.isInteger(total) ||
    active < 1 ||
    active > total ||
    total > maximumMatches
  )
    return;
  return { active, total };
}
export function findResult(tabId: string, raw: Record<string, unknown>): PageFindEvent | null {
  const { requestId, matched } = raw;
  if (
    typeof requestId !== "string" ||
    !requestId ||
    requestId.length > browserLimits.requestChars ||
    typeof matched !== "boolean"
  )
    return null;
  return { type: "findResult", tabId, requestId, matched, ordinal: findOrdinal(raw) };
}
export function managedBrowser(tab?: BrowserSlotTab | null): tab is BrowserSlotTab {
  return (
    !!tab && tab.mode === "user" && !!tab.webKit && !tab.suspended && !agentControlledPage(tab)
  );
}
