import type {
  BrowserBounds,
  BrowserNavigationActor,
  BrowserTabMode,
  BrowserViewEvent,
} from "../shared/bridgeContract";
import { evaluateNavigationPolicy } from "./browserPolicy";

export interface BrowserGuestEvents {
  readonly onWillNavigate: (url: string, preventDefault: () => void) => void;
  readonly onDidNavigate: (url: string, canGoBack: boolean, canGoForward: boolean) => void;
  readonly onLoadingChanged: (isLoading: boolean) => void;
  readonly onTitleUpdated: (title: string) => void;
}

export interface BrowserGuestHandle {
  readonly partition: string;
  loadURL(url: string): void;
  goBack(): void;
  goForward(): void;
  reload(): void;
  setBounds(bounds: BrowserBounds): void;
  attach(): void;
  detach(): void;
  destroy(clearStorage: boolean): Promise<void>;
}

export interface BrowserGuestFactory {
  createGuest(partition: string, events: BrowserGuestEvents): BrowserGuestHandle;
}

export interface BrowserTabRecord {
  readonly tabId: string;
  readonly mode: BrowserTabMode;
  readonly partition: string;
  lastUrl: string;
  title: string;
  lastUsedSeq: number;
  agentActive: boolean;
  allowedHosts: readonly string[];
  guest: BrowserGuestHandle | null;
}

function resolveActorForRecord(record: BrowserTabRecord): BrowserNavigationActor {
  if (record.agentActive) return "agent";
  return "user";
}

export function createBrowserGuestCallbacks(
  record: BrowserTabRecord,
  emitEvent: (event: BrowserViewEvent) => void
): BrowserGuestEvents {
  return {
    onWillNavigate(url, preventDefault) {
      const actor = resolveActorForRecord(record);
      const policy = evaluateNavigationPolicy(url, actor, record.allowedHosts);
      if (!policy.allowed) {
        preventDefault();
        emitEvent({
          type: "blocked",
          tabId: record.tabId,
          url,
          reason: policy.reason,
          actor,
        });
      }
    },
    onDidNavigate(url, canGoBack, canGoForward) {
      record.lastUrl = url;
      emitEvent({
        type: "navigation",
        tabId: record.tabId,
        url,
        canGoBack,
        canGoForward,
        isLoading: false,
      });
    },
    onLoadingChanged(isLoading) {
      emitEvent({
        type: "navigation",
        tabId: record.tabId,
        url: record.lastUrl,
        canGoBack: false,
        canGoForward: false,
        isLoading,
      });
    },
    onTitleUpdated(title) {
      record.title = title;
      emitEvent({ type: "title", tabId: record.tabId, title });
    },
  };
}
