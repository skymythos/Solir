import type { BrowserSlotTab } from "../state/types";
import type { ControllerContext } from "./types";
import { applyAnnotationPickedEvent, setPicking } from "./browserAnnotationHandlers";
import type { ParsedBrowserEvent } from "./browserSlotParsers";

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

export function applyBrowserEvent(ctx: ControllerContext, ev: ParsedBrowserEvent): void {
  if (ev.type === "exitPicker") {
    void setPicking(ctx, ev.tabId, false);
    return;
  }
  if (ev.type === "annotationPicked") {
    if (ev.tabId === ctx.store.getState().activeBrowserTabId) applyAnnotationPickedEvent(ctx, ev);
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
