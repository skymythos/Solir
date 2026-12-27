import { rememberVisit, updateVisitTitle } from "../state/browserLibrary";
import type { BrowserSlotTab } from "../state/types";
import type { ControllerContext } from "./types";
import { applyAnnotationPickedEvent, setPicking } from "./browserAnnotationHandlers";
import type { ParsedBrowserEvent } from "../types/browserSlotParsers";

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

function pageResult(
  ctx: ControllerContext,
  ev: Extract<ParsedBrowserEvent, { type: "findResult" | "screenshot" | "cacheCleared" }>
) {
  if (ev.type === "cacheCleared") return ctx.showToast(ctx.i18n.t("web:page.cacheCleared"));
  if (ev.type === "screenshot") {
    if (ev.success) return ctx.showToast(ctx.i18n.t("web:page.copied"));
    return ctx.showToast(ctx.i18n.t("web:page.failed"));
  }
  const { requestId } = ev;
  let status: "miss" | "found" = "miss";
  if (ev.matched) status = "found";
  ctx.store.setState((s) => ({
    browserTabs: updateTabById(s.browserTabs, ev.tabId, (tab) => {
      if (tab.find?.requestId !== requestId) return tab;
      return { ...tab, find: { requestId, status, ordinal: ev.ordinal } };
    }),
  }));
}

function updateTitle(ctx: ControllerContext, ev: Extract<ParsedBrowserEvent, { type: "title" }>) {
  ctx.store.setState((s) => {
    let browserLibrary = s.browserLibrary;
    const browserTabs = updateTabById(s.browserTabs, ev.tabId, (tab) => {
      if (ev.url && ev.url !== tab.url) return tab;
      if (
        ev.url &&
        !tab.isLoading &&
        !tab.failure &&
        tab.mode === "user" &&
        !tab.agentActive &&
        !tab.agentNavigation
      )
        browserLibrary = updateVisitTitle(browserLibrary, ev.url, ev.title);
      return { ...tab, title: ev.title };
    });
    return { browserTabs, browserLibrary };
  });
}

function navigation(
  ctx: ControllerContext,
  ev: Extract<ParsedBrowserEvent, { type: "navigation" }>
) {
  ctx.store.setState((s) => {
    let browserLibrary = s.browserLibrary;
    const browserTabs = updateTabById(s.browserTabs, ev.tabId, (tab) => {
      const { url, isLoading, canGoBack, canGoForward, agentNavigation } = ev;
      if (!isLoading && !tab.failure && tab.mode === "user" && !tab.agentActive && !agentNavigation)
        browserLibrary = rememberVisit(browserLibrary, url, ev.title);
      let find = tab.find;
      if (isLoading || tab.url !== url) find = undefined;
      return {
        ...tab,
        url,
        agentNavigation,
        canGoBack,
        canGoForward,
        isLoading,
        find,
        pickerPaused: false,
        blockedReason: undefined,
      };
    });
    return { browserTabs, browserLibrary };
  });
}

export function applyBrowserEvent(ctx: ControllerContext, ev: ParsedBrowserEvent): void {
  if (ev.type === "findResult" || ev.type === "cacheCleared" || ev.type === "screenshot")
    return pageResult(ctx, ev);
  if (ev.type === "documentFailed") {
    if (ctx.store.getState().activeBrowserTabId === ev.tabId)
      ctx.showToast(ctx.i18n.t("web:page.failed"));
    return;
  }
  if (ev.type === "exitPicker") {
    void setPicking(ctx, ev.tabId, false);
    return;
  }
  if (ev.type === "annotationPicked") {
    if (ev.tabId === ctx.store.getState().activeBrowserTabId) applyAnnotationPickedEvent(ctx, ev);
    return;
  }
  applyTabEvent(ctx, ev);
}

function applyTabEvent(
  ctx: ControllerContext,
  ev: Exclude<
    ParsedBrowserEvent,
    {
      type:
        | "findResult"
        | "screenshot"
        | "cacheCleared"
        | "annotationPicked"
        | "exitPicker"
        | "documentFailed";
    }
  >
) {
  const patchTab = (patch: (tab: BrowserSlotTab) => BrowserSlotTab) => {
    ctx.store.setState((s) => ({ browserTabs: updateTabById(s.browserTabs, ev.tabId, patch) }));
  };
  if (ev.type === "load")
    return patchTab((tab) => ({
      ...tab,
      failure: ev.failure,
      isLoading: !ev.failure,
      find: undefined,
      pickerPaused: false,
    }));
  if (ev.type === "pickerPaused") return patchTab((tab) => ({ ...tab, pickerPaused: ev.paused }));
  if (ev.type === "navigation") return navigation(ctx, ev);
  if (ev.type === "title") return updateTitle(ctx, ev);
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
        agentNavigation: ev.active || !!tab.agentNavigation,
      }));
      return { browserTabs: nextTabs, browserAgentActive: nextTabs.some((t) => t.agentActive) };
    });
    return;
  }
  patchTab((tab) => ({ ...tab, blockedReason: ev.reason }));
  ctx.showToast(ev.reason);
}
