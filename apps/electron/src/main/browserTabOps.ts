import type {
  BrowserBounds,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserNavigationActor,
  BrowserViewEvent,
  DetailBounds,
} from "../shared/bridgeContract";
import {
  createTabRecord,
  findLruEvictionCandidate,
  type BrowserGuestHandle,
  type BrowserTabRecord,
} from "./browserGuestTypes";
import {
  resolveClampedBrowserBounds,
  resolvePartitionForTab,
  USER_BROWSER_PARTITION,
} from "./browserPolicy";

export type AuxiliaryBrowserRequest = Extract<
  BrowserBridgeRequest,
  {
    readonly op:
      | "setBounds"
      | "setModalVisible"
      | "setAgentActive"
      | "toggleDevTools"
      | "showAgentCursorOverlay"
      | "hideAgentCursorOverlay"
      | "listTabs"
      | "goBack"
      | "goForward"
      | "reload"
      | "setAnnotationMode"
      | "syncAnnotationPins";
  }
>;

export type BrowserSimpleGuestOp = Extract<
  BrowserBridgeRequest,
  { readonly op: "goBack" | "goForward" | "reload" | "setAnnotationMode" | "syncAnnotationPins" }
>;

export function toggleTabDevTools(
  record: BrowserTabRecord | undefined,
  tabId: string
): BrowserBridgeResponse {
  if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
  if (record.mode !== "user" || record.partition !== USER_BROWSER_PARTITION) {
    return { ok: false, error: "DevTools is only permitted on user browser tabs" };
  }
  if (record.agentActive) {
    return { ok: false, error: "DevTools is blocked while agent control is active" };
  }
  if (record.guest === null || !record.guest.toggleDevTools) {
    return { ok: false, error: `No active browser guest for tab: ${tabId}` };
  }
  record.guest.toggleDevTools();
  return { ok: true };
}

export async function showTabAgentOverlay(
  record: BrowserTabRecord | undefined,
  tabId: string,
  statusText: string
): Promise<BrowserBridgeResponse> {
  if (!record || record.guest === null) {
    return { ok: false, error: `No active browser guest for tab: ${tabId}` };
  }
  const label = statusText.trim() || "Agent active";
  if (record.guest.showAgentCursorOverlay) {
    await record.guest.showAgentCursorOverlay(label);
  }
  return { ok: true };
}

export async function hideTabAgentOverlay(
  record: BrowserTabRecord | undefined,
  tabId: string
): Promise<BrowserBridgeResponse> {
  if (!record || record.guest === null) {
    return { ok: false, error: `No active browser guest for tab: ${tabId}` };
  }
  if (record.guest.hideAgentCursorOverlay) {
    await record.guest.hideAgentCursorOverlay();
  }
  return { ok: true };
}

export async function applyAgentNavigationOverlay(
  guest: BrowserGuestHandle | null,
  actor: BrowserNavigationActor
): Promise<void> {
  if (actor !== "agent" || guest === null) return;
  if (guest.closeDevTools) guest.closeDevTools();
  if (guest.showAgentCursorOverlay) {
    await guest.showAgentCursorOverlay("Agent navigating");
  }
}

export async function applyAgentActiveOverlay(
  guest: BrowserGuestHandle | null,
  active: boolean
): Promise<void> {
  if (guest === null) return;
  if (active) {
    if (guest.closeDevTools) guest.closeDevTools();
    if (guest.showAgentCursorOverlay) await guest.showAgentCursorOverlay("Agent active");
    return;
  }
  if (guest.hideAgentCursorOverlay) await guest.hideAgentCursorOverlay();
}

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

export interface UpsertTabRecordParams {
  readonly tabs: Map<string, BrowserTabRecord>;
  readonly req: Extract<BrowserBridgeRequest, { readonly op: "openTab" }>;
  readonly normalizedUrl: string;
  readonly allowedHosts: readonly string[];
  readonly actor: BrowserNavigationActor;
  readonly seq: number;
}

export function upsertBrowserTabRecord(params: UpsertTabRecordParams): BrowserTabRecord {
  const { tabs, req, normalizedUrl, allowedHosts, actor, seq } = params;
  const existing = tabs.get(req.tabId);
  if (existing) {
    existing.lastUrl = normalizedUrl;
    existing.lastUsedSeq = seq;
    existing.allowedHosts = allowedHosts;
    if (actor === "agent") existing.agentActive = true;
    return existing;
  }
  const created = createTabRecord({
    tabId: req.tabId,
    mode: req.mode,
    partition: resolvePartitionForTab(req.mode, req.tabId),
    normalizedUrl,
    seq,
    agentActive: actor === "agent",
    allowedHosts,
  });
  tabs.set(req.tabId, created);
  return created;
}

export async function destroyTabRecords(records: readonly BrowserTabRecord[]): Promise<void> {
  for (const tab of records) {
    if (tab.guest !== null) {
      await tab.guest.destroy(tab.mode === "preview");
      tab.guest = null;
    }
  }
}

export async function evictLruTabs(args: {
  readonly tabs: ReadonlyMap<string, BrowserTabRecord>;
  readonly maxLiveViews: number;
  readonly incomingTabId: string;
  readonly activeTabId: string | null;
  readonly countLive: () => number;
  readonly emitEvent: (event: BrowserViewEvent) => void;
}): Promise<void> {
  while (args.countLive() >= args.maxLiveViews) {
    const victim = findLruEvictionCandidate(
      args.tabs.values(),
      args.incomingTabId,
      args.activeTabId
    );
    if (victim === null) return;
    const guest = victim.guest;
    victim.guest = null;
    if (guest !== null) await guest.destroy(false);
    args.emitEvent({ type: "suspended", tabId: victim.tabId, lastUrl: victim.lastUrl });
  }
}

export function syncActiveGuestVisibility(args: {
  readonly active: BrowserTabRecord | undefined;
  readonly bounds: BrowserBounds;
  readonly detailBounds: DetailBounds | null;
  readonly modalVisible: boolean;
}): void {
  const { active, bounds, detailBounds, modalVisible } = args;
  if (!active || active.guest === null) return;
  const effective = resolveClampedBrowserBounds(bounds, detailBounds);
  if (modalVisible || effective.width <= 0 || effective.height <= 0) {
    active.guest.detach();
    return;
  }
  active.guest.attach();
  active.guest.setBounds(effective);
}
