import type {
  BrowserBounds,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserNavigationActor,
  BrowserViewEvent,
  DetailBounds,
} from "../shared/bridgeContract";
import {
  buildBrowserTabListResponse,
  captureTabSnapshotIfLive,
  countLiveBrowserGuests,
  createBrowserGuestCallbacks,
  type BrowserGuestEvents,
  type BrowserGuestFactory,
  type BrowserGuestHandle,
  type BrowserTabRecord,
} from "./browserGuestTypes";
import {
  evaluateNavigationPolicy,
  MAX_LIVE_BROWSER_VIEWS,
  mergeAllowedHosts,
  resolveClampedBrowserBounds,
} from "./browserPolicy";
import {
  applyAgentActiveOverlay,
  applyAgentNavigationOverlay,
  destroyTabRecords,
  dispatchSimpleGuestOp,
  evictLruTabs,
  hideTabAgentOverlay,
  showTabAgentOverlay,
  syncActiveGuestVisibility,
  toggleTabDevTools,
  upsertBrowserTabRecord,
  type AuxiliaryBrowserRequest,
} from "./browserTabOps";
import {
  dispatchBrowserCookieRequest,
  isBrowserCookieRequest,
  type BrowserCookieService,
} from "./chromeCookieImporter";

export type { BrowserGuestEvents, BrowserGuestFactory, BrowserGuestHandle };
export { resolveClampedBrowserBounds };

const DEFAULT_BOUNDS: BrowserBounds = { x: 0, y: 0, width: 0, height: 0 };

export class BrowserViewManager {
  private readonly factory: BrowserGuestFactory;
  private readonly emitEvent: (event: BrowserViewEvent) => void;
  private readonly maxLiveViews: number;
  private readonly cookieService?: BrowserCookieService;
  private readonly tabs = new Map<string, BrowserTabRecord>();
  private activeTabId: string | null = null;
  private bounds: BrowserBounds = DEFAULT_BOUNDS;
  private detailBounds: DetailBounds | null = null;
  private modalVisible = false;
  private accessSeq = 0;

  constructor(
    factory: BrowserGuestFactory,
    emitEvent: (event: BrowserViewEvent) => void,
    maxLiveViews: number = MAX_LIVE_BROWSER_VIEWS,
    cookieService?: BrowserCookieService
  ) {
    this.factory = factory;
    this.emitEvent = emitEvent;
    this.maxLiveViews = maxLiveViews;
    this.cookieService = cookieService;
  }

  get liveGuestCount(): number {
    return countLiveBrowserGuests(this.tabs.values());
  }

  setDetailBounds(bounds: DetailBounds | null): void {
    this.detailBounds = bounds;
    this.syncActiveVisibility();
  }

  toggleDevTools(tabId: string): BrowserBridgeResponse {
    return toggleTabDevTools(this.tabs.get(tabId), tabId);
  }

  showAgentCursorOverlay(tabId: string, statusText: string): Promise<BrowserBridgeResponse> {
    return showTabAgentOverlay(this.tabs.get(tabId), tabId, statusText);
  }

  hideAgentCursorOverlay(tabId: string): Promise<BrowserBridgeResponse> {
    return hideTabAgentOverlay(this.tabs.get(tabId), tabId);
  }

  async handleRequest(req: BrowserBridgeRequest): Promise<BrowserBridgeResponse> {
    if (isBrowserCookieRequest(req)) return dispatchBrowserCookieRequest(this.cookieService, req);
    if (req.op === "openTab") return this.openTab(req);
    if (req.op === "activateTab") return this.activateTab(req.tabId, req.bounds);
    if (req.op === "closeTab") return this.closeTab(req.tabId);
    if (req.op === "navigate") {
      return this.navigate(req.tabId, req.url, req.actor ?? "user", req.allowedHosts);
    }
    return this.handleAuxiliaryRequest(req);
  }

  private async handleAuxiliaryRequest(
    req: AuxiliaryBrowserRequest
  ): Promise<BrowserBridgeResponse> {
    if (req.op === "setBounds") return this.setBounds(req.bounds);
    if (req.op === "setModalVisible") return this.setModalVisible(req.visible);
    if (req.op === "setAgentActive") {
      return this.setAgentActive(req.tabId, req.active, req.allowedHosts);
    }
    if (req.op === "toggleDevTools") return this.toggleDevTools(req.tabId);
    if (req.op === "showAgentCursorOverlay") {
      return this.showAgentCursorOverlay(req.tabId, req.statusText);
    }
    if (req.op === "hideAgentCursorOverlay") return this.hideAgentCursorOverlay(req.tabId);
    if (req.op === "listTabs") {
      return buildBrowserTabListResponse(this.tabs.values(), this.activeTabId);
    }
    return dispatchSimpleGuestOp(this.tabs, req);
  }

  async disposeAll(): Promise<void> {
    const records = Array.from(this.tabs.values());
    this.tabs.clear();
    this.activeTabId = null;
    await destroyTabRecords(records);
  }

  private async openTab(
    req: Extract<BrowserBridgeRequest, { readonly op: "openTab" }>
  ): Promise<BrowserBridgeResponse> {
    const actor = req.actor ?? "user";
    const mergedHosts = mergeAllowedHosts(this.tabs.get(req.tabId)?.allowedHosts, req.allowedHosts);
    const policy = evaluateNavigationPolicy(req.url, actor, mergedHosts);
    if (!policy.allowed) {
      this.emitEvent({
        type: "blocked",
        tabId: req.tabId,
        url: req.url,
        reason: policy.reason,
        actor,
      });
      return { ok: false, error: policy.reason };
    }
    if (req.bounds) this.bounds = req.bounds;
    const record = upsertBrowserTabRecord({
      tabs: this.tabs,
      req,
      normalizedUrl: policy.normalizedUrl,
      allowedHosts: mergedHosts,
      actor,
      seq: this.nextSeq(),
    });
    await this.ensureLiveGuest(record, false);
    this.switchActiveTab(record);
    await applyAgentNavigationOverlay(record.guest, actor);
    record.guest?.loadURL(policy.normalizedUrl);
    return buildBrowserTabListResponse(this.tabs.values(), this.activeTabId);
  }

  private async activateTab(tabId: string, bounds?: BrowserBounds): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
    if (bounds) this.bounds = bounds;
    record.lastUsedSeq = this.nextSeq();
    await this.ensureLiveGuest(record, record.guest === null);
    this.switchActiveTab(record);
    return buildBrowserTabListResponse(this.tabs.values(), this.activeTabId);
  }

  private async closeTab(tabId: string): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return buildBrowserTabListResponse(this.tabs.values(), this.activeTabId);
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) this.activeTabId = null;
    await destroyTabRecords([record]);
    return buildBrowserTabListResponse(this.tabs.values(), this.activeTabId);
  }

  private async navigate(
    tabId: string,
    url: string,
    actor: BrowserNavigationActor,
    allowedHosts?: readonly string[]
  ): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
    const effectiveHosts = mergeAllowedHosts(record.allowedHosts, allowedHosts);
    const policy = evaluateNavigationPolicy(url, actor, effectiveHosts);
    if (!policy.allowed) {
      this.emitEvent({ type: "blocked", tabId, url, reason: policy.reason, actor });
      return { ok: false, error: policy.reason };
    }
    record.lastUrl = policy.normalizedUrl;
    record.lastUsedSeq = this.nextSeq();
    await this.ensureLiveGuest(record, false);
    await applyAgentNavigationOverlay(record.guest, actor);
    record.guest?.loadURL(policy.normalizedUrl);
    return { ok: true };
  }

  private setBounds(bounds: BrowserBounds): BrowserBridgeResponse {
    this.bounds = bounds;
    this.syncActiveVisibility();
    return { ok: true };
  }

  private async setModalVisible(visible: boolean): Promise<BrowserBridgeResponse> {
    this.modalVisible = visible;
    if (visible && this.activeTabId !== null) {
      const tabId = this.activeTabId;
      const dataUrl = await captureTabSnapshotIfLive(this.tabs.get(tabId));
      if (!this.modalVisible) return { ok: true };
      if (dataUrl) this.emitEvent({ type: "snapshot", tabId, dataUrl });
    } else if (!visible && this.activeTabId !== null) {
      this.emitEvent({ type: "snapshot", tabId: this.activeTabId, dataUrl: null });
    }
    this.syncActiveVisibility();
    return { ok: true };
  }

  private async setAgentActive(
    tabId: string,
    active: boolean,
    allowedHosts?: readonly string[]
  ): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
    record.agentActive = active;
    if (allowedHosts) record.allowedHosts = mergeAllowedHosts(record.allowedHosts, allowedHosts);
    await applyAgentActiveOverlay(record.guest, active);
    this.emitEvent({ type: "agentState", tabId, active });
    return { ok: true };
  }

  private async ensureLiveGuest(record: BrowserTabRecord, restoreUrl: boolean): Promise<void> {
    if (record.guest !== null) return;
    await evictLruTabs({
      tabs: this.tabs,
      maxLiveViews: this.maxLiveViews,
      incomingTabId: record.tabId,
      activeTabId: this.activeTabId,
      countLive: () => this.liveGuestCount,
      emitEvent: this.emitEvent,
    });
    const guest = this.factory.createGuest(
      record.partition,
      createBrowserGuestCallbacks(record, this.emitEvent)
    );
    record.guest = guest;
    if (restoreUrl && record.lastUrl.length > 0) {
      guest.loadURL(record.lastUrl);
      this.emitEvent({ type: "restored", tabId: record.tabId, url: record.lastUrl });
    }
  }

  private switchActiveTab(nextTab: BrowserTabRecord): void {
    if (this.activeTabId !== null && this.activeTabId !== nextTab.tabId) {
      this.tabs.get(this.activeTabId)?.guest?.detach();
    }
    this.activeTabId = nextTab.tabId;
    this.syncActiveVisibility();
  }

  private syncActiveVisibility(): void {
    if (this.activeTabId === null) return;
    syncActiveGuestVisibility({
      active: this.tabs.get(this.activeTabId),
      bounds: this.bounds,
      detailBounds: this.detailBounds,
      modalVisible: this.modalVisible,
    });
  }

  private nextSeq(): number {
    this.accessSeq += 1;
    return this.accessSeq;
  }
}
