import type { ParsedIntentRegistry } from "../intents";
import type { BrowserAnnotationItem } from "../state/store";
import { toggleBrowserTabDevTools } from "./browserDevToolsHelper";
import {
  parseBrowserBridgeResponse,
  type BrowserSlotBridge,
  type ParsedBrowserEvent,
} from "./browserSlotParsers";
import type { ControllerContext } from "./types";

export type BrowserExtraHandlers = Pick<
  ParsedIntentRegistry,
  | "browser.toggleDevTools"
  | "browser.setAnnotationMode"
  | "browser.updateAnnotationComment"
  | "browser.removeAnnotation"
  | "browser.clearAnnotations"
  | "browser.submitAnnotationsBatch"
  | "browser.setCookieDialogOpen"
  | "browser.listChromeProfiles"
  | "browser.importChromeCookies"
  | "browser.importJsonCookies"
  | "browser.clearCookies"
>;

export type SendBatchChatPromptFn = (prompt: string) => Promise<void> | void;

let annotationSeq = 0;

function nextAnnotationId(): string {
  annotationSeq += 1;
  return `ann-${annotationSeq}`;
}

export function formatBrowserAnnotationsPrompt(
  items: readonly BrowserAnnotationItem[],
  extraPrompt?: string
): string {
  const lines: string[] = [`Browser UI Annotations (${items.length}):`, ""];
  items.forEach((item, idx) => {
    lines.push(`${idx + 1}. Page: ${item.url}`);
    lines.push(`   Element: <${item.tagName}> \`${item.selector}\``);
    if (item.textExcerpt) {
      lines.push(`   Text: "${item.textExcerpt}"`);
    }
    const note = item.comment.trim() || "Inspect and improve this UI element.";
    lines.push(`   Note: ${note}`);
    lines.push("");
  });
  const suffix = extraPrompt?.trim();
  if (suffix) {
    lines.push(suffix);
  }
  return lines.join("\n").trim();
}

export function syncAnnotationPinsForTab(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  explicitTabId?: string | null
): void {
  const bridge = getBridge();
  if (!bridge) return;
  const state = ctx.store.getState();
  const tabId = explicitTabId ?? state.activeBrowserTabId;
  if (!tabId) return;
  const pins = state.browserAnnotations
    .filter((item) => item.tabId === tabId)
    .map((item, idx) => ({
      id: item.id,
      index: idx + 1,
      selector: item.selector,
      comment: item.comment,
    }));
  void bridge.invoke({ op: "syncAnnotationPins", tabId, pins }).catch(() => null);
}

export function applyAnnotationPickedEvent(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  ev: Extract<ParsedBrowserEvent, { readonly type: "annotationPicked" }>
): void {
  const item: BrowserAnnotationItem = {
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
  syncAnnotationPinsForTab(ctx, getBridge, ev.tabId);
}

async function runCookieOperation(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  request: Record<string, unknown>,
  onSuccess: (parsed: ReturnType<typeof parseBrowserBridgeResponse>) => void
): Promise<void> {
  const bridge = getBridge();
  if (!bridge) return;
  ctx.store.setState({ browserCookieBusy: true });
  try {
    const raw = await bridge.invoke(request).catch(() => null);
    if (!raw) return;
    const parsed = parseBrowserBridgeResponse(raw, ctx.store.getState().browserTabs);
    if (!parsed.ok) {
      ctx.showToast(parsed.error ?? "Cookie operation failed");
      return;
    }
    onSuccess(parsed);
  } finally {
    ctx.store.setState({ browserCookieBusy: false });
  }
}

function reloadActiveUserTabIfPresent(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null
): void {
  const bridge = getBridge();
  if (!bridge) return;
  const state = ctx.store.getState();
  const activeTab = state.browserTabs.find((t) => t.tabId === state.activeBrowserTabId);
  if (activeTab && activeTab.mode === "user") {
    void bridge.invoke({ op: "reload", tabId: activeTab.tabId }).catch(() => null);
  }
}

function buildAnnotationHandlers(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  sendChatPrompt?: SendBatchChatPromptFn
): Pick<
  BrowserExtraHandlers,
  | "browser.setAnnotationMode"
  | "browser.updateAnnotationComment"
  | "browser.removeAnnotation"
  | "browser.clearAnnotations"
  | "browser.submitAnnotationsBatch"
> {
  return {
    "browser.setAnnotationMode": async (intent) => {
      const tabId = intent.tabId ?? ctx.store.getState().activeBrowserTabId;
      ctx.store.setState({ browserAnnotationMode: intent.enabled });
      const bridge = getBridge();
      if (!bridge || !tabId) return;
      await bridge
        .invoke({ op: "setAnnotationMode", tabId, enabled: intent.enabled })
        .catch(() => null);
      if (intent.enabled) syncAnnotationPinsForTab(ctx, getBridge, tabId);
    },
    "browser.updateAnnotationComment": (intent) => {
      ctx.store.setState((s) => ({
        browserAnnotations: s.browserAnnotations.map((item) => {
          if (item.id !== intent.id) return item;
          return { ...item, comment: intent.comment };
        }),
      }));
      syncAnnotationPinsForTab(ctx, getBridge);
    },
    "browser.removeAnnotation": (intent) => {
      const target = ctx.store.getState().browserAnnotations.find((item) => item.id === intent.id);
      ctx.store.setState((s) => ({
        browserAnnotations: s.browserAnnotations.filter((item) => item.id !== intent.id),
      }));
      syncAnnotationPinsForTab(ctx, getBridge, target?.tabId);
    },
    "browser.clearAnnotations": () => {
      ctx.store.setState({ browserAnnotations: [] });
      syncAnnotationPinsForTab(ctx, getBridge);
    },
    "browser.submitAnnotationsBatch": async (intent) => {
      const state = ctx.store.getState();
      if (state.browserAnnotations.length === 0) return;
      const prompt = formatBrowserAnnotationsPrompt(state.browserAnnotations, intent.extraPrompt);
      const count = state.browserAnnotations.length;
      const tabId = state.activeBrowserTabId;
      ctx.store.setState({
        browserAnnotations: [],
        browserAnnotationMode: false,
        reviewRailOpen: false,
        activeTab: "chat",
      });
      const bridge = getBridge();
      if (bridge && tabId) {
        await bridge.invoke({ op: "setAnnotationMode", tabId, enabled: false }).catch(() => null);
        await bridge.invoke({ op: "syncAnnotationPins", tabId, pins: [] }).catch(() => null);
      }
      if (sendChatPrompt) await sendChatPrompt(prompt);
      ctx.showToast(`Sent ${count} browser annotations to AI`);
    },
  };
}

export function buildBrowserExtraHandlers(
  ctx: ControllerContext,
  getBridge: () => BrowserSlotBridge | null,
  sendChatPrompt?: SendBatchChatPromptFn
): BrowserExtraHandlers {
  const listProfiles = () =>
    runCookieOperation(ctx, getBridge, { op: "listChromeProfiles" }, (parsed) => {
      if (parsed.profiles) ctx.store.setState({ chromeProfiles: parsed.profiles });
    });

  const handleImportResult = (parsed: ReturnType<typeof parseBrowserBridgeResponse>) => {
    const info = parsed.cookieImport;
    if (info) {
      ctx.showToast(`Imported ${info.importedCount} cookies (${info.domainsCount} domains)`);
    }
    ctx.store.setState({ browserCookieDialogOpen: false });
    reloadActiveUserTabIfPresent(ctx, getBridge);
  };

  return {
    ...buildAnnotationHandlers(ctx, getBridge, sendChatPrompt),
    "browser.toggleDevTools": (intent) => toggleBrowserTabDevTools(ctx, getBridge, intent.tabId),
    "browser.setCookieDialogOpen": async (intent) => {
      ctx.store.setState({ browserCookieDialogOpen: intent.open });
      if (intent.open) await listProfiles();
    },
    "browser.listChromeProfiles": () => listProfiles(),
    "browser.importChromeCookies": (intent) =>
      runCookieOperation(
        ctx,
        getBridge,
        {
          op: "importChromeCookies",
          profileId: intent.profileId,
          domainFilter: intent.domainFilter,
        },
        handleImportResult
      ),
    "browser.importJsonCookies": (intent) =>
      runCookieOperation(
        ctx,
        getBridge,
        {
          op: "importJsonCookies",
          rawPayload: intent.rawPayload,
          domainFilter: intent.domainFilter,
        },
        handleImportResult
      ),
    "browser.clearCookies": () =>
      runCookieOperation(ctx, getBridge, { op: "clearCookies" }, () => {
        ctx.showToast("Cleared browser cookies");
        reloadActiveUserTabIfPresent(ctx, getBridge);
      }),
  };
}
