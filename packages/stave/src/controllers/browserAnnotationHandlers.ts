import type { BrowserSlotRequest } from "@solir/native-spec";
import {
  syncAnnotationPinsForTab,
  adjustAnnotation,
  editComment,
  restoreVisibility,
} from "./browserAdjustments";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { finishAnnotationBatch, formatBrowserAnnotationsPrompt } from "./browserAnnotationSend";
import type { BrowserAnnotationItem } from "../state/viewTypes";
import { toggleBrowserTabDevTools } from "./browserDevToolsHelper";
import { parseBrowserBridgeResponse, type ParsedBrowserEvent } from "../types/browserSlotParsers";
import type { ControllerContext } from "./types";

export type BrowserExtraHandlers = Pick<
  ParsedIntentRegistry,
  | "browser.toggleDevTools"
  | "browser.setAnnotationMode"
  | "browser.adjustAnnotation"
  | "browser.updateAnnotationComment"
  | "browser.removeAnnotation"
  | "browser.clearAnnotations"
  | "browser.submitAnnotationsBatch"
  | "browser.setCookieDialogOpen"
  | "browser.importJsonCookies"
  | "browser.clearCookies"
>;

export type SendBatchChatPromptFn = (prompt: string) => Promise<boolean>;

let annotationSeq = 0;

function nextAnnotationId(): string {
  annotationSeq += 1;
  return `ann-${annotationSeq}`;
}

export function applyAnnotationPickedEvent(
  ctx: ControllerContext,
  ev: Extract<ParsedBrowserEvent, { readonly type: "annotationPicked" }>
): void {
  const state = ctx.store.getState();
  if (!state.browserAnnotationMode || state.browserAnnotationExit) return;
  if (ev.index) {
    const current = state.browserAnnotations[ev.index - 1];
    if (
      !current ||
      current.tabId !== ev.tabId ||
      current.url !== ev.url ||
      current.selector !== ev.selector
    )
      return;
    ctx.store.setState({
      browserAnnotations: state.browserAnnotations.map((item) => {
        if (item !== current) return item;
        return { ...item, editing: true, adjusting: ev.adjusting, rect: ev.rect };
      }),
    });
    return;
  }
  const item: BrowserAnnotationItem = {
    editing: true,
    adjusting: ev.adjusting,
    basis: ev.basis,
    area: ev.area,
    id: nextAnnotationId(),
    tabId: ev.tabId,
    url: ev.url,
    selector: ev.selector,
    tagName: ev.tagName,
    textExcerpt: ev.textExcerpt,
    rect: ev.rect,
    comment: "",
    thumbnailDataUrl: ev.thumbnailDataUrl,
    createdAt: new Date().toISOString(),
  };
  ctx.store.setState((s) => ({ browserAnnotations: [...s.browserAnnotations, item] }));
  syncAnnotationPinsForTab(ctx, ev.tabId);
}

async function runCookieOperation(
  ctx: ControllerContext,
  request: Extract<BrowserSlotRequest, { op: "importJsonCookies" | "clearCookies" }>,
  onSuccess: (parsed: ReturnType<typeof parseBrowserBridgeResponse>) => void
): Promise<void> {
  const bridge = ctx.native.desktop.browser;
  if (!bridge || ctx.store.getState().browserCookieBusy) return;
  ctx.store.setState({ browserCookieBusy: true });
  try {
    const raw = await bridge.invoke(request).catch(() => null);
    if (!raw) return ctx.showToast(ctx.i18n.t("web:page.cookieError"));
    const parsed = parseBrowserBridgeResponse(raw, ctx.store.getState().browserTabs);
    if (!parsed.ok) {
      ctx.showToast(ctx.i18n.t("web:page.cookieError"));
      return;
    }
    onSuccess(parsed);
  } finally {
    ctx.store.setState({ browserCookieBusy: false });
  }
}

function reloadActiveUserTabIfPresent(ctx: ControllerContext): void {
  const bridge = ctx.native.desktop.browser;
  if (!bridge) return;
  const state = ctx.store.getState();
  const activeTab = state.browserTabs.find((t) => t.tabId === state.activeBrowserTabId);
  if (activeTab && activeTab.mode === "user") {
    void bridge.invoke({ op: "reload", tabId: activeTab.tabId }).catch(() => null);
  }
}

export async function setPicking(
  ctx: ControllerContext,
  tabId: string | null | undefined,
  enabled: boolean
) {
  const { browser: bridge } = ctx.native.desktop;
  const state = ctx.store.getState();
  if (!bridge || !tabId || state.activeBrowserTabId !== tabId) return;
  if (!enabled && state.browserAnnotations.length) {
    ctx.store.setState({ browserAnnotationExit: true });
    return;
  }
  const response = await bridge
    .invoke({ op: "setAnnotationMode", tabId, enabled })
    .catch(() => null);
  if (
    ctx.store.getState().sessionViewKey !== state.sessionViewKey ||
    ctx.store.getState().activeBrowserTabId !== tabId
  )
    return;
  if (!parseBrowserBridgeResponse(response, ctx.store.getState().browserTabs).ok)
    return ctx.showToast(ctx.i18n.t("web:page.failed"));
  ctx.store.setState({ browserAnnotationMode: enabled, browserAnnotationExit: false });
  if (enabled) {
    restoreVisibility(ctx, tabId);
    syncAnnotationPinsForTab(ctx, tabId);
  }
}

function buildAnnotationHandlers(
  ctx: ControllerContext,
  sendChatPrompt?: SendBatchChatPromptFn
): Pick<
  BrowserExtraHandlers,
  | "browser.setAnnotationMode"
  | "browser.adjustAnnotation"
  | "browser.updateAnnotationComment"
  | "browser.removeAnnotation"
  | "browser.clearAnnotations"
  | "browser.submitAnnotationsBatch"
> {
  return {
    "browser.setAnnotationMode": async (intent) => {
      const { activeBrowserTabId, browserAnnotationExit } = ctx.store.getState();
      const tabId = intent.tabId ?? activeBrowserTabId;
      if (intent.enabled && browserAnnotationExit && tabId === activeBrowserTabId) {
        ctx.store.setState({ browserAnnotationExit: false });
        return;
      }
      await setPicking(ctx, tabId, intent.enabled);
    },
    "browser.adjustAnnotation": (intent) => adjustAnnotation(ctx, intent),
    "browser.updateAnnotationComment": (intent) => editComment(ctx, intent),
    "browser.removeAnnotation": (intent) => {
      const target = ctx.store.getState().browserAnnotations.find((item) => item.id === intent.id);
      ctx.store.setState((s) => ({
        browserAnnotations: s.browserAnnotations.filter((item) => item.id !== intent.id),
      }));
      syncAnnotationPinsForTab(ctx, target?.tabId);
    },
    "browser.clearAnnotations": () => {
      const { browserAnnotationExit, activeBrowserTabId } = ctx.store.getState();
      ctx.store.setState({ browserAnnotations: [], browserAnnotationExit: false });
      syncAnnotationPinsForTab(ctx);
      if (browserAnnotationExit) return setPicking(ctx, activeBrowserTabId, false);
    },
    "browser.submitAnnotationsBatch": async (intent) => {
      const state = ctx.store.getState();
      if (state.browserAnnotations.length === 0) return;
      const prompt = formatBrowserAnnotationsPrompt(state.browserAnnotations, intent.extraPrompt);

      if (sendChatPrompt && (await sendChatPrompt(prompt))) await finishAnnotationBatch(ctx, state);
    },
  };
}

export function buildBrowserExtraHandlers(
  ctx: ControllerContext,
  sendChatPrompt?: SendBatchChatPromptFn
): BrowserExtraHandlers {
  const handleImportResult = (parsed: ReturnType<typeof parseBrowserBridgeResponse>) => {
    const info = parsed.cookieImport;
    if (info) {
      ctx.showToast(
        ctx.i18n.t("web:page.cookieSuccess", {
          count: info.importedCount,
          domains: info.domainsCount,
        })
      );
    }
    ctx.store.setState({ browserCookieDialogOpen: false });
    reloadActiveUserTabIfPresent(ctx);
  };

  return {
    ...buildAnnotationHandlers(ctx, sendChatPrompt),
    "browser.toggleDevTools": (intent) => toggleBrowserTabDevTools(ctx, intent.tabId),
    "browser.setCookieDialogOpen": (intent) => {
      ctx.store.setState({ browserCookieDialogOpen: intent.open });
    },
    "browser.importJsonCookies": (intent) =>
      runCookieOperation(
        ctx,
        {
          op: "importJsonCookies",
          rawPayload: intent.rawPayload,
          domainFilter: intent.domainFilter,
        },
        handleImportResult
      ),
    "browser.clearCookies": () =>
      runCookieOperation(ctx, { op: "clearCookies" }, () => {
        ctx.store.setState({ browserCookieDialogOpen: false });
        ctx.showToast(ctx.i18n.t("web:page.cookieCleared"));
        reloadActiveUserTabIfPresent(ctx);
      }),
  };
}
