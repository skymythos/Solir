import { applyManagement } from "./browserManagement";
import type { BrowserSlotBridge, BrowserSlotRequest } from "@solir/native-spec";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { hasPageNotes } from "../state/tabSafety";
import type { StaveState } from "../state/types";
import { bindResourceTab, removeResourceTab, isBoundResource } from "../state/resourceTabs";
import { detachedTabId } from "../state/workspaceTabs";
import { browserTools, type BrowserTools } from "./browserTools";
import { applyBrowserEvent } from "./browserSlotEvents";
import {
  buildBrowserExtraHandlers,
  setPicking,
  type BrowserExtraHandlers,
  type SendBatchChatPromptFn,
} from "./browserAnnotationHandlers";
import {
  parseBrowserBridgeEvent,
  parseBrowserBridgeResponse,
  toHostBrowserMode,
} from "../types/browserSlotParsers";
import type { ControllerContext } from "./types";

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

type BrowserHandlers = BrowserCoreHandlers & BrowserExtraHandlers & BrowserTools;

function hasOverlayModalOpen(state: StaveState): boolean {
  return (
    (state.browserAnnotationMode &&
      state.browserAnnotations.some(
        (item) => item.editing && item.tabId === state.activeBrowserTabId
      ) &&
      isBrowserSlotDisplayed(state)) ||
    state.browserOverlays.size > 0 ||
    state.spotlightOpen ||
    state.newProjectDialogOpen ||
    state.browserCookieDialogOpen ||
    state.activeApprovalModalId !== null ||
    state.mobileDrawerOpen
  );
}

function isBrowserSlotDisplayed(state: StaveState) {
  if (state.activeTab !== "chat" || !state.workbenchOpen || state.workbenchTab !== "browser")
    return false;
  return !state.detachedTabIds.includes(
    detachedTabId(state.activeSessionId, state.activeWorkspaceTabId)
  );
}

function syncBrowserResponse(ctx: ControllerContext, raw: unknown) {
  const parsed = parseBrowserBridgeResponse(raw, ctx.store.getState().browserTabs);
  if (!parsed.ok) {
    if (parsed.error) ctx.showToast(parsed.error);
    return false;
  }
  const tabs = parsed.tabs;
  if (tabs)
    ctx.store.setState({ browserTabs: tabs, browserAgentActive: tabs.some((t) => t.agentActive) });
  return true;
}

async function invokeBrowser(ctx: ControllerContext, request: BrowserSlotRequest) {
  const bridge = ctx.native.desktop.browser;
  if (!bridge) return;
  const origin = ctx.store.getState();
  const raw = await bridge.invoke(request).catch(() => null);
  if (!raw || !syncBrowserResponse(ctx, raw) || !("tabId" in request)) return;
  const id = request.tabId;
  if (request.op === "closeTab")
    return removeResourceTab(ctx.store, origin.sessionViewKey, "browser", id);
  if (request.op === "openTab" || request.op === "activateTab") {
    bindResourceTab(ctx.store, origin, "browser", id);
    const state = ctx.store.getState();
    if (state.activeBrowserTabId !== id && state.activeBrowserTabId) {
      await bridge.invoke({ op: "activateTab", tabId: state.activeBrowserTabId }).catch(() => null);
    }
  }
}

function nextTabId() {
  return `btab-${globalThis.crypto.randomUUID()}`;
}

function buildBrowserHandlers(
  ctx: ControllerContext,
  invokeBridge: (request: BrowserSlotRequest) => Promise<void>
): BrowserCoreHandlers {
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
        mode: toHostBrowserMode(intent.mode),
        bounds: intent.bounds,
        allowedHosts: intent.allowedHosts,
      }),
    "browser.activateTab": (intent) =>
      invokeBridge({ op: "activateTab", tabId: intent.tabId, bounds: intent.bounds }),
    "browser.closeTab": ({ tabId }) => {
      if (hasPageNotes(ctx.store.getState(), tabId))
        return ctx.showToast(ctx.i18n.t("web:page.finishAnnotations"));
      return invokeBridge({ op: "closeTab", tabId });
    },
    "browser.navigate": (intent) => {
      const tabId = resolveTab(intent.tabId);
      if (!tabId) {
        return invokeBridge({
          op: "openTab",
          tabId: nextTabId(),
          url: intent.url,
          actor: intent.actor,
          mode: ({ agent: "preview", user: "user" } as const)[intent.actor ?? "user"],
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
    "browser.setModalVisible": ({ owner = "window", visible }) => {
      const previous = ctx.store.getState().browserOverlays;
      if (previous.has(owner) === visible) return;
      const browserOverlays = new Set(previous);
      if (visible) browserOverlays.add(owner);
      else browserOverlays.delete(owner);
      ctx.store.setState({ browserOverlays });
    },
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

async function restoreBrowser(ctx: ControllerContext, bridge: BrowserSlotBridge, id: string) {
  const list = await bridge.invoke({ op: "listTabs" }).catch(() => null);
  const state = ctx.store.getState();
  if (!list || state.activeBrowserTabId !== id || !isBrowserSlotDisplayed(state)) return;
  const parsed = parseBrowserBridgeResponse(list, state.browserTabs);
  if (!parsed.tabs) return;
  if (!parsed.tabs.some((tab) => tab.tabId === id)) {
    ctx.store.setState({ browserTabs: state.browserTabs.filter((tab) => tab.tabId !== id) });
    return;
  }
  if (parsed.activeTabId === id) {
    syncBrowserResponse(ctx, list);
    return;
  }
  const raw = await bridge.invoke({ op: "activateTab", tabId: id }).catch(() => null);
  if (raw && ctx.store.getState().activeBrowserTabId === id) syncBrowserResponse(ctx, raw);
}

function newlyOpenedBrowser(prev: StaveState, state: StaveState, id: string) {
  if (!isBoundResource(state, "browser", id)) return true;
  if (prev.sessionViewKey !== state.sessionViewKey || prev.detachedTabIds !== state.detachedTabIds)
    return false;
  return (
    !prev.workspaceTabs.some((tab) => tab.kind === "browser" && tab.targetId === id) &&
    state.browserTabs.some((tab) => tab.tabId === id)
  );
}

function syncPicker(ctx: ControllerContext, state: StaveState, prev: StaveState) {
  const tabId = state.activeBrowserTabId;
  if (tabId === prev.activeBrowserTabId && state.sessionViewKey === prev.sessionViewKey) return;
  if (prev.browserAnnotationMode && prev.activeBrowserTabId) {
    void ctx.native.desktop.browser
      ?.invoke({ op: "setAnnotationMode", tabId: prev.activeBrowserTabId, enabled: false })
      .catch(() => null);
  }
  if (tabId && state.browserAnnotationMode) void setPicking(ctx, tabId, true);
}

function attachBrowserOverlayWatcher(ctx: ControllerContext) {
  return ctx.store.subscribe((state, prev) => {
    const bridge = ctx.native.desktop.browser;
    if (!bridge) return;
    syncPicker(ctx, state, prev);
    const modalVisible = hasOverlayModalOpen(state);
    if (modalVisible !== hasOverlayModalOpen(prev))
      void bridge.invoke({ op: "setModalVisible", visible: modalVisible }).catch(() => null);
    const visible = isBrowserSlotDisplayed(state);
    const wasVisible = isBrowserSlotDisplayed(prev);
    const id = state.activeBrowserTabId;
    if (visible === wasVisible && id === prev.activeBrowserTabId) return;
    if (wasVisible && !visible) {
      void bridge
        .invoke({ op: "setBounds", bounds: { x: 0, y: 0, width: 0, height: 0 } })
        .catch(() => null);
    }
    if (!visible || !id || newlyOpenedBrowser(prev, state, id)) return;
    void restoreBrowser(ctx, bridge, id);
  });
}

export function createBrowserSlotController(
  ctx: ControllerContext,
  sendChatPrompt?: SendBatchChatPromptFn
): { readonly handlers: BrowserHandlers; readonly dispose: () => void } {
  const bridge = ctx.native.desktop.browser;
  if (bridge) ctx.store.setState({ browserAvailable: true });
  const unsubEvents = bridge?.onEvent((raw) => {
    if (applyManagement(ctx, raw)) return;
    const parsed = parseBrowserBridgeEvent(raw);
    if (parsed) applyBrowserEvent(ctx, parsed);
  });
  const unsubStore = attachBrowserOverlayWatcher(ctx);
  const invokeBridge = (request: BrowserSlotRequest) => invokeBrowser(ctx, request);

  return {
    handlers: {
      ...buildBrowserHandlers(ctx, invokeBridge),
      ...browserTools(ctx),
      ...buildBrowserExtraHandlers(ctx, sendChatPrompt),
    },
    dispose: () => {
      unsubEvents?.();
      unsubStore();
    },
  };
}
