import type {
  BrowserAnnotationPin,
  BrowserAnnotationRect,
  BrowserBounds,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserNavigationActor,
  BrowserTabMode,
  BrowserTabSummary,
  BrowserViewEvent,
} from "../shared/bridgeContract";
import { evaluateNavigationPolicy } from "./browserPolicy";

export interface BrowserAnnotationPickEvent {
  readonly url: string;
  readonly selector: string;
  readonly tagName: string;
  readonly textExcerpt: string;
  readonly rect: BrowserAnnotationRect;
  readonly thumbnailDataUrl?: string;
}

export interface BrowserGuestEvents {
  readonly onWillNavigate: (url: string, preventDefault: () => void) => void;
  readonly onDidNavigate: (url: string, canGoBack: boolean, canGoForward: boolean) => void;
  readonly onLoadingChanged: (isLoading: boolean) => void;
  readonly onTitleUpdated: (title: string) => void;
  readonly onAnnotationPicked?: (pick: BrowserAnnotationPickEvent) => void;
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
  captureSnapshot?(): Promise<string | null>;
  setAnnotationMode?(enabled: boolean): Promise<void>;
  syncAnnotationPins?(pins: readonly BrowserAnnotationPin[]): Promise<void>;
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
    onAnnotationPicked(pick) {
      emitEvent({
        type: "annotationPicked",
        tabId: record.tabId,
        url: pick.url,
        selector: pick.selector,
        tagName: pick.tagName,
        textExcerpt: pick.textExcerpt,
        rect: pick.rect,
        thumbnailDataUrl: pick.thumbnailDataUrl,
      });
    },
  };
}

export function countLiveBrowserGuests(tabs: Iterable<BrowserTabRecord>): number {
  let count = 0;
  for (const tab of tabs) {
    if (tab.guest !== null) count += 1;
  }
  return count;
}

export function findLruEvictionCandidate(
  tabs: Iterable<BrowserTabRecord>,
  incomingTabId: string,
  activeTabId: string | null
): BrowserTabRecord | null {
  let victim: BrowserTabRecord | null = null;
  for (const tab of tabs) {
    if (tab.guest === null || tab.tabId === incomingTabId || tab.tabId === activeTabId) continue;
    if (victim === null || tab.lastUsedSeq < victim.lastUsedSeq) victim = tab;
  }
  return victim;
}

export interface CreateTabRecordInput {
  readonly tabId: string;
  readonly mode: BrowserTabMode;
  readonly partition: string;
  readonly normalizedUrl: string;
  readonly seq: number;
  readonly allowedHosts: readonly string[];
}

export function createTabRecord(input: CreateTabRecordInput): BrowserTabRecord {
  return {
    tabId: input.tabId,
    mode: input.mode,
    partition: input.partition,
    lastUrl: input.normalizedUrl,
    title: input.normalizedUrl,
    lastUsedSeq: input.seq,
    agentActive: false,
    allowedHosts: input.allowedHosts,
    guest: null,
  };
}

export async function captureTabSnapshotIfLive(
  record: BrowserTabRecord | undefined
): Promise<string | null> {
  if (!record || record.guest === null || !record.guest.captureSnapshot) return null;
  return record.guest.captureSnapshot().catch(() => null);
}

export function buildBrowserTabListResponse(
  tabs: Iterable<BrowserTabRecord>,
  activeTabId: string | null
): BrowserBridgeResponse {
  const summaries: BrowserTabSummary[] = Array.from(tabs, (tab) => ({
    tabId: tab.tabId,
    mode: tab.mode,
    url: tab.lastUrl,
    title: tab.title,
    suspended: tab.guest === null,
    agentActive: tab.agentActive,
    partition: tab.partition,
  }));
  return { ok: true, tabs: summaries, activeTabId };
}

export type BrowserSimpleGuestOp = Extract<
  BrowserBridgeRequest,
  { readonly op: "goBack" | "goForward" | "reload" | "setAnnotationMode" | "syncAnnotationPins" }
>;

async function dispatchAnnotationOp(
  guest: BrowserGuestHandle | null | undefined,
  req: Extract<BrowserSimpleGuestOp, { readonly op: "setAnnotationMode" | "syncAnnotationPins" }>
): Promise<BrowserBridgeResponse> {
  if (!guest) return { ok: true };
  if (req.op === "setAnnotationMode" && guest.setAnnotationMode) {
    await guest.setAnnotationMode(req.enabled);
  }
  if (req.op === "syncAnnotationPins" && guest.syncAnnotationPins) {
    await guest.syncAnnotationPins(req.pins);
  }
  return { ok: true };
}

export async function dispatchSimpleGuestOp(
  tabs: ReadonlyMap<string, BrowserTabRecord>,
  req: BrowserSimpleGuestOp
): Promise<BrowserBridgeResponse> {
  const record = tabs.get(req.tabId);
  if (req.op === "setAnnotationMode" || req.op === "syncAnnotationPins") {
    return dispatchAnnotationOp(record?.guest, req);
  }
  if (!record || record.guest === null) {
    return { ok: false, error: `No active browser guest for tab: ${req.tabId}` };
  }
  if (req.op === "goBack") record.guest.goBack();
  if (req.op === "goForward") record.guest.goForward();
  if (req.op === "reload") record.guest.reload();
  return { ok: true };
}
