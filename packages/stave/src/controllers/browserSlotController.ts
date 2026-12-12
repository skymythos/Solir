import type { ParsedIntentRegistry } from "../intents";
import type { BrowserSlotTab, StaveState } from "../state/store";
import {
  applyAnnotationPickedEvent,
  buildBrowserExtraHandlers,
  type BrowserExtraHandlers,
  type SendBatchChatPromptFn,
} from "./browserAnnotationHandlers";
import {
  parseBrowserBridgeEvent,
  parseBrowserBridgeResponse,
  resolveWindowElectronBrowserBridge,
  toElectronBrowserMode,
  type BrowserSlotBridge,
  type ParsedBrowserEvent,
} from "./browserSlotParsers";
import type { ControllerContext } from "./types";

export type { BrowserSlotBridge };

type BrowserCoreHandlers = Pick<
  ParsedIntentRegistry,
  | "browser.openTab"
  | "browser.activateTab"
  | "browser.closeTab"
  | "browser.navigate"
  | "browser.goBack"
  | "browser.goForward"
  | "browser.reload"
  | "browser.setBounds"
  | "browser.setModalVisible"
  | "browser.setAgentActive"
>;

type BrowserHandlers = BrowserCoreHandlers & BrowserExtraHandlers;

const NOOP = () => {};

function hasOverlayModalOpen(state: StaveState): boolean {
  return (
    state.spotlightOpen ||
    state.newProjectDialogOpen ||
    state.settingsDialogOpen ||
    state.browserCookieDialogOpen ||
    state.activeApprovalModalId !== null ||
    state.mobileDrawerOpen
  );
}

function isBrowserSlotDisplayed(state: StaveState): boolean {
  if (state.activeTab !== "chat") return false;
  if (state.workspaceLayoutMode === "full") {
    const activeTab = state.workspaceTabs.find((tab) => tab.id === state.activeWorkspaceTabId);
    return activeTab?.kind === "browser";
  }
  return state.workbenchOpen && state.workbenchTab === "browser";
}

function updateTabById(
  tabs: readonly BrowserSlotTab[],
  tabId: string,
  patch: (tab: BrowserSlotTab) => BrowserSlotTab
): readonly BrowserSlotTab[] {
  return tabs.map((tab) => {
    if (tab.tabId !== tabId) return tab;
    return patch(tab);
  });
}

function applyBrowserEvent(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  ev: ParsedBrowserEvent
): void {
  if (ev.type === "annotationPicked") {
    applyAnnotationPickedEvent(ctx, getBridge, ev);
    return;
  }
  const patchTab = (patch: (tab: BrowserSlotTab) => BrowserSlotTab) => {
    ctx.store.setState((s) => ({ browserTabs: updateTabById(s.browserTabs, ev.tabId, patch) }));
  };
  if (ev.type === "navigation") {
    patchTab((tab) => ({
      ...tab,
      url: ev.url,
      canGoBack: ev.canGoBack,
      canGoForward: ev.canGoForward,
      isLoading: ev.isLoading,
      blockedReason: undefined,
    }));
    return;
  }
  if (ev.type === "title") {
    patchTab((tab) => ({ ...tab, title: ev.title }));
    return;
  }
  if (ev.type === "suspended") {
    patchTab((tab) => ({ ...tab, url: ev.lastUrl || tab.url, suspended: true }));
    return;
  }
  if (ev.type === "restored") {
    patchTab((tab) => ({ ...tab, url: ev.url || tab.url, suspended: false }));
    return;
  }
  if (ev.type === "snapshot") {
    patchTab((tab) => ({ ...tab, snapshotDataUrl: ev.dataUrl }));
    return;
  }
  if (ev.type === "agentState") {
    ctx.store.setState((s) => {
      const nextTabs = updateTabById(s.browserTabs, ev.tabId, (tab) => ({
        ...tab,
        agentActive: ev.active,
      }));
      return { browserTabs: nextTabs, browserAgentActive: nextTabs.some((t) => t.agentActive) };
    });
    return;
  }
  patchTab((tab) => ({ ...tab, blockedReason: ev.reason }));
  ctx.showToast(ev.reason);
}

function syncBrowserResponse(ctx: ControllerContext, raw: unknown): void {
  const parsed = parseBrowserBridgeResponse(raw, ctx.store.getState().browserTabs);
  if (!parsed.ok && parsed.error) {
    ctx.showToast(parsed.error);
    return;
  }
  const nextTabs = parsed.tabs;
  if (!nextTabs) return;
  ctx.store.setState((s) => {
    let nextActiveTabId = s.activeBrowserTabId;
    if (parsed.activeTabId !== undefined) nextActiveTabId = parsed.activeTabId;
    return {
      browserTabs: nextTabs,
      activeBrowserTabId: nextActiveTabId,
      browserAgentActive: nextTabs.some((t) => t.agentActive),
    };
  });
}

function buildBrowserHandlers(
  ctx: ControllerContext,
  invokeBridge: (request: Record<string, unknown>) => Promise<void>
): BrowserCoreHandlers {
  let tabSeq = 0;
  const nextTabId = (): string => {
    tabSeq += 1;
    return `btab-${tabSeq}`;
  };
  const resolveTab = (explicit?: string): string | null =>
    explicit ?? ctx.store.getState().activeBrowserTabId;
  const runSimpleTabOp = (op: "goBack" | "goForward" | "reload", explicit?: string) => {
    const tabId = resolveTab(explicit);
    if (!tabId) return;
    return invokeBridge({ op, tabId });
  };

  return {
    "browser.openTab": (intent) =>
      invokeBridge({
        op: "openTab",
        tabId: intent.tabId ?? nextTabId(),
        url: intent.url,
        mode: toElectronBrowserMode(intent.mode),
        bounds: intent.bounds,
        allowedHosts: intent.allowedHosts,
      }),
    "browser.activateTab": (intent) =>
      invokeBridge({ op: "activateTab", tabId: intent.tabId, bounds: intent.bounds }),
    "browser.closeTab": (intent) => invokeBridge({ op: "closeTab", tabId: intent.tabId }),
    "browser.navigate": (intent) => {
      const tabId = resolveTab(intent.tabId);
      if (!tabId) {
        return invokeBridge({
          op: "openTab",
          tabId: nextTabId(),
          url: intent.url,
          mode: "user",
          allowedHosts: intent.allowedHosts,
        });
      }
      return invokeBridge({
        op: "navigate",
        tabId,
        url: intent.url,
        actor: intent.actor,
        allowedHosts: intent.allowedHosts,
      });
    },
    "browser.goBack": (intent) => runSimpleTabOp("goBack", intent.tabId),
    "browser.goForward": (intent) => runSimpleTabOp("goForward", intent.tabId),
    "browser.reload": (intent) => runSimpleTabOp("reload", intent.tabId),
    "browser.setBounds": (intent) => invokeBridge({ op: "setBounds", bounds: intent.bounds }),
    "browser.setModalVisible": (intent) =>
      invokeBridge({ op: "setModalVisible", visible: intent.visible }),
    "browser.setAgentActive": (intent) => {
      const tabId = resolveTab(intent.tabId);
      if (!tabId) return;
      return invokeBridge({
        op: "setAgentActive",
        tabId,
        active: intent.active,
        allowedHosts: intent.allowedHosts,
      });
    },
  };
}

function attachBrowserOverlayWatcher(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null
): () => void {
  let lastModalVisible = hasOverlayModalOpen(ctx.store.getState());
  let lastSlotVisible = isBrowserSlotDisplayed(ctx.store.getState());

  return ctx.store.subscribe((state) => {
    const bridge = getBridge();
    if (!bridge) return;
    const modalVisible = hasOverlayModalOpen(state);
    if (modalVisible !== lastModalVisible) {
      lastModalVisible = modalVisible;
      void bridge.invoke({ op: "setModalVisible", visible: modalVisible }).catch(() => null);
    }
    const slotVisible = isBrowserSlotDisplayed(state);
    if (slotVisible !== lastSlotVisible) {
      lastSlotVisible = slotVisible;
      if (!slotVisible) {
        void bridge
          .invoke({ op: "setBounds", bounds: { x: 0, y: 0, width: 0, height: 0 } })
          .catch(() => null);
      }
    }
  });
}

export function createBrowserSlotController(
  ctx: ControllerContext,
  explicitBridge?: BrowserSlotBridge | null,
  sendChatPrompt?: SendBatchChatPromptFn
): { readonly handlers: BrowserHandlers; readonly dispose: () => void } {
  const getBridge = (): BrowserSlotBridge | null => {
    if (explicitBridge !== undefined) return explicitBridge;
    return resolveWindowElectronBrowserBridge();
  };

  const initialBridge = getBridge();
  if (initialBridge) ctx.store.setState({ browserAvailable: true });

  let unsubEvents = NOOP;
  if (initialBridge && typeof initialBridge.onEvent === "function") {
    unsubEvents = initialBridge.onEvent((raw) => {
      const parsed = parseBrowserBridgeEvent(raw);
      if (parsed) applyBrowserEvent(ctx, getBridge, parsed);
    });
  }

  const unsubStore = attachBrowserOverlayWatcher(ctx, getBridge);
  const invokeBridge = async (request: Record<string, unknown>): Promise<void> => {
    const bridge = getBridge();
    if (!bridge) return;
    if (!ctx.store.getState().browserAvailable) ctx.store.setState({ browserAvailable: true });
    const raw = await bridge.invoke(request).catch(() => null);
    if (raw) syncBrowserResponse(ctx, raw);
  };

  return {
    handlers: {
      ...buildBrowserHandlers(ctx, invokeBridge),
      ...buildBrowserExtraHandlers(ctx, getBridge, sendChatPrompt),
    },
    dispose: () => {
      unsubEvents();
      unsubStore();
    },
  };
}
