import type {
  BrowserBounds,
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserNavigationActor,
  BrowserTabSummary,
  BrowserViewEvent,
  DetailBounds,
} from "../shared/bridgeContract";
import {
  createBrowserGuestCallbacks,
  type BrowserGuestEvents,
  type BrowserGuestFactory,
  type BrowserGuestHandle,
  type BrowserTabRecord,
} from "./browserGuestTypes";
import {
  evaluateNavigationPolicy,
  MAX_LIVE_BROWSER_VIEWS,
  resolveClampedBrowserBounds,
  resolvePartitionForTab,
} from "./browserPolicy";

export type { BrowserGuestEvents, BrowserGuestFactory, BrowserGuestHandle };
export { resolveClampedBrowserBounds };

const DEFAULT_BOUNDS: BrowserBounds = { x: 0, y: 0, width: 0, height: 0 };

export class BrowserViewManager {
  private readonly factory: BrowserGuestFactory;
  private readonly emitEvent: (event: BrowserViewEvent) => void;
  private readonly maxLiveViews: number;
  private readonly tabs = new Map<string, BrowserTabRecord>();
  private activeTabId: string | null = null;
  private bounds: BrowserBounds = DEFAULT_BOUNDS;
  private detailBounds: DetailBounds | null = null;
  private modalVisible = false;
  private accessSeq = 0;

  constructor(
    factory: BrowserGuestFactory,
    emitEvent: (event: BrowserViewEvent) => void,
    maxLiveViews: number = MAX_LIVE_BROWSER_VIEWS
  ) {
    this.factory = factory;
    this.emitEvent = emitEvent;
    this.maxLiveViews = maxLiveViews;
  }

  get liveGuestCount(): number {
    let count = 0;
    for (const tab of this.tabs.values()) {
      if (tab.guest !== null) count += 1;
    }
    return count;
  }

  setDetailBounds(bounds: DetailBounds | null): void {
    this.detailBounds = bounds;
    this.syncActiveVisibility();
  }

  async handleRequest(req: BrowserBridgeRequest): Promise<BrowserBridgeResponse> {
    if (req.op === "openTab") return this.openTab(req);
    if (req.op === "activateTab") return this.activateTab(req.tabId, req.bounds);
    if (req.op === "closeTab") return this.closeTab(req.tabId);
    if (req.op === "navigate") {
      return this.navigate(req.tabId, req.url, req.actor ?? "user", req.allowedHosts);
    }
    if (req.op === "setBounds") return this.setBounds(req.bounds);
    if (req.op === "setModalVisible") return this.setModalVisible(req.visible);
    if (req.op === "setAgentActive")
      return this.setAgentActive(req.tabId, req.active, req.allowedHosts);
    if (req.op === "listTabs") return this.buildTabListResponse();
    return this.handleHistoryOp(req.op, req.tabId);
  }

  async disposeAll(): Promise<void> {
    const records = Array.from(this.tabs.values());
    this.tabs.clear();
    this.activeTabId = null;
    for (const tab of records) {
      if (tab.guest !== null) {
        await tab.guest.destroy(tab.mode === "preview");
        tab.guest = null;
      }
    }
  }

  private async openTab(
    req: Extract<BrowserBridgeRequest, { readonly op: "openTab" }>
  ): Promise<BrowserBridgeResponse> {
    const policy = evaluateNavigationPolicy(req.url, "user", req.allowedHosts);
    if (!policy.allowed) return { ok: false, error: policy.reason };
    if (req.bounds) this.bounds = req.bounds;
    const record = this.upsertTabRecord(req, policy.normalizedUrl);
    await this.ensureLiveGuest(record, false);
    this.switchActiveTab(record);
    record.guest?.loadURL(policy.normalizedUrl);
    return this.buildTabListResponse();
  }

  private upsertTabRecord(
    req: Extract<BrowserBridgeRequest, { readonly op: "openTab" }>,
    normalizedUrl: string
  ): BrowserTabRecord {
    const existing = this.tabs.get(req.tabId);
    if (existing) {
      existing.lastUrl = normalizedUrl;
      existing.lastUsedSeq = this.nextSeq();
      return existing;
    }
    const created: BrowserTabRecord = {
      tabId: req.tabId,
      mode: req.mode,
      partition: resolvePartitionForTab(req.mode, req.tabId),
      lastUrl: normalizedUrl,
      title: normalizedUrl,
      lastUsedSeq: this.nextSeq(),
      agentActive: false,
      allowedHosts: req.allowedHosts ?? [],
      guest: null,
    };
    this.tabs.set(req.tabId, created);
    return created;
  }

  private async activateTab(tabId: string, bounds?: BrowserBounds): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
    if (bounds) this.bounds = bounds;
    record.lastUsedSeq = this.nextSeq();
    const wasSuspended = record.guest === null;
    await this.ensureLiveGuest(record, wasSuspended);
    this.switchActiveTab(record);
    return this.buildTabListResponse();
  }

  private async closeTab(tabId: string): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return this.buildTabListResponse();
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) this.activeTabId = null;
    if (record.guest !== null) {
      await record.guest.destroy(record.mode === "preview");
      record.guest = null;
    }
    return this.buildTabListResponse();
  }

  private async navigate(
    tabId: string,
    url: string,
    actor: BrowserNavigationActor,
    allowedHosts?: readonly string[]
  ): Promise<BrowserBridgeResponse> {
    const record = this.tabs.get(tabId);
    if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
    const policy = evaluateNavigationPolicy(url, actor, allowedHosts ?? record.allowedHosts);
    if (!policy.allowed) {
      this.emitEvent({ type: "blocked", tabId, url, reason: policy.reason, actor });
      return { ok: false, error: policy.reason };
    }
    record.lastUrl = policy.normalizedUrl;
    record.lastUsedSeq = this.nextSeq();
    await this.ensureLiveGuest(record, false);
    record.guest?.loadURL(policy.normalizedUrl);
    return { ok: true };
  }

  private setBounds(bounds: BrowserBounds): BrowserBridgeResponse {
    this.bounds = bounds;
    this.syncActiveVisibility();
    return { ok: true };
  }

  private setModalVisible(visible: boolean): BrowserBridgeResponse {
    this.modalVisible = visible;
    this.syncActiveVisibility();
    return { ok: true };
  }

  private setAgentActive(
    tabId: string,
    active: boolean,
    allowedHosts?: readonly string[]
  ): BrowserBridgeResponse {
    const record = this.tabs.get(tabId);
    if (!record) return { ok: false, error: `Unknown browser tab: ${tabId}` };
    record.agentActive = active;
    if (allowedHosts) record.allowedHosts = allowedHosts;
    this.emitEvent({ type: "agentState", tabId, active });
    return { ok: true };
  }

  private handleHistoryOp(
    op: "goBack" | "goForward" | "reload",
    tabId: string
  ): BrowserBridgeResponse {
    const record = this.tabs.get(tabId);
    if (!record || record.guest === null) {
      return { ok: false, error: `No active browser guest for tab: ${tabId}` };
    }
    if (op === "goBack") record.guest.goBack();
    if (op === "goForward") record.guest.goForward();
    if (op === "reload") record.guest.reload();
    return { ok: true };
  }

  private async ensureLiveGuest(record: BrowserTabRecord, restoreUrl: boolean): Promise<void> {
    if (record.guest !== null) return;
    await this.evictLruIfNeeded(record.tabId);
    const callbacks = createBrowserGuestCallbacks(record, this.emitEvent);
    const guest = this.factory.createGuest(record.partition, callbacks);
    record.guest = guest;
    if (restoreUrl && record.lastUrl.length > 0) {
      guest.loadURL(record.lastUrl);
      this.emitEvent({ type: "restored", tabId: record.tabId, url: record.lastUrl });
    }
  }

  private async evictLruIfNeeded(incomingTabId: string): Promise<void> {
    while (this.liveGuestCount >= this.maxLiveViews) {
      const victim = this.findLruEvictionCandidate(incomingTabId);
      if (victim === null) return;
      const guest = victim.guest;
      victim.guest = null;
      if (guest !== null) await guest.destroy(false);
      this.emitEvent({ type: "suspended", tabId: victim.tabId, lastUrl: victim.lastUrl });
    }
  }

  private findLruEvictionCandidate(incomingTabId: string): BrowserTabRecord | null {
    let victim: BrowserTabRecord | null = null;
    for (const tab of this.tabs.values()) {
      if (tab.guest === null || tab.tabId === incomingTabId || tab.tabId === this.activeTabId) {
        continue;
      }
      if (victim === null || tab.lastUsedSeq < victim.lastUsedSeq) victim = tab;
    }
    return victim;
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
    const active = this.tabs.get(this.activeTabId);
    if (!active || active.guest === null) return;
    const effective = resolveClampedBrowserBounds(this.bounds, this.detailBounds);
    if (this.modalVisible || effective.width <= 0 || effective.height <= 0) {
      active.guest.detach();
      return;
    }
    active.guest.attach();
    active.guest.setBounds(effective);
  }

  private buildTabListResponse(): BrowserBridgeResponse {
    const tabs: BrowserTabSummary[] = Array.from(this.tabs.values(), (tab) => ({
      tabId: tab.tabId,
      mode: tab.mode,
      url: tab.lastUrl,
      title: tab.title,
      suspended: tab.guest === null,
      agentActive: tab.agentActive,
      partition: tab.partition,
    }));
    return { ok: true, tabs, activeTabId: this.activeTabId };
  }

  private nextSeq(): number {
    this.accessSeq += 1;
    return this.accessSeq;
  }
}
