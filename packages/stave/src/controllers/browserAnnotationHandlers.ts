import type { ParsedIntentRegistry } from "../intents";
import { finishAnnotationBatch } from "./browserAnnotationSend";
import type { BrowserAnnotationItem } from "../state/store";
import { toggleBrowserTabDevTools } from "./browserDevToolsHelper";
import { parseBrowserBridgeResponse, type ParsedBrowserEvent } from "./browserSlotParsers";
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
  | "browser.importJsonCookies"
  | "browser.clearCookies"
>;

export type SendBatchChatPromptFn = (prompt: string) => Promise<boolean>;

let annotationSeq = 0;

function nextAnnotationId(): string {
  annotationSeq += 1;
  return `ann-${annotationSeq}`;
}

function formatAnnotationPageUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin === "null")
      return "[private URL]";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return "[private URL]";
  }
}

export function formatBrowserAnnotationsPrompt(
  items: readonly BrowserAnnotationItem[],
  extraPrompt?: string
): string {
  const lines: string[] = [`Browser UI Annotations (${items.length}):`, ""];
  items.forEach((item, idx) => {
    lines.push(`${idx + 1}. Page: ${formatAnnotationPageUrl(item.url)}`);
    lines.push(`   Element: <${item.tagName}> \`${item.selector}\``);
    if (item.area) {
      const { x, y, width, height } = item.rect;
      lines.push(
        "   Selection in viewport pixels: " +
          [x, y, width, height].join(", ") +
          " (x, y, width, height)"
      );
    }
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
  explicitTabId?: string | null
): void {
  const bridge = ctx.native.desktop.browser;
  if (!bridge) return;
  const state = ctx.store.getState();
  const tabId = explicitTabId ?? state.activeBrowserTabId;
  if (!tabId) return;
  const pins = state.browserAnnotations
    .map((item, idx) => ({
      tabId: item.tabId,
      index: idx + 1,
      selector: item.selector,
      page: item.url,
      area: item.area,
    }))
    .filter((pin) => pin.tabId === tabId);
  void bridge.invoke({ op: "syncAnnotationPins", tabId, pins }).catch(() => null);
}

export function applyAnnotationPickedEvent(
  ctx: ControllerContext,
  ev: Extract<ParsedBrowserEvent, { readonly type: "annotationPicked" }>
): void {
  const state = ctx.store.getState();
  if (!state.browserAnnotationMode) return;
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
        return { ...item, editing: true, rect: ev.rect };
      }),
    });
    return;
  }
  const item: BrowserAnnotationItem = {
    editing: true,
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
  request: Record<string, unknown>,
  onSuccess: (parsed: ReturnType<typeof parseBrowserBridgeResponse>) => void
): Promise<void> {
  const bridge = ctx.native.desktop.browser;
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
  const bridge = ctx.native.desktop.browser;
  if (!bridge || !tabId || ctx.store.getState().activeBrowserTabId !== tabId) return;
  const response = await bridge.invoke({ op: "setAnnotationMode", tabId, enabled });
  if (
    !parseBrowserBridgeResponse(response, ctx.store.getState().browserTabs).ok ||
    ctx.store.getState().activeBrowserTabId !== tabId
  )
    return;
  ctx.store.setState({ browserAnnotationMode: enabled });
  if (enabled) syncAnnotationPinsForTab(ctx, tabId);
}

function buildAnnotationHandlers(
  ctx: ControllerContext,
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
      await setPicking(ctx, tabId, intent.enabled);
    },
    "browser.updateAnnotationComment": (intent) => {
      ctx.store.setState((s) => ({
        browserAnnotations: s.browserAnnotations.map((item) => {
          if (item.id !== intent.id) return item;
          return { ...item, comment: intent.comment, editing: false };
        }),
      }));
    },
    "browser.removeAnnotation": (intent) => {
      const target = ctx.store.getState().browserAnnotations.find((item) => item.id === intent.id);
      ctx.store.setState((s) => ({
        browserAnnotations: s.browserAnnotations.filter((item) => item.id !== intent.id),
      }));
      syncAnnotationPinsForTab(ctx, target?.tabId);
    },
    "browser.clearAnnotations": () => {
      ctx.store.setState({ browserAnnotations: [] });
      syncAnnotationPinsForTab(ctx);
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
      ctx.showToast(`Imported ${info.importedCount} cookies (${info.domainsCount} domains)`);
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
        ctx.showToast("Cleared browser cookies");
        reloadActiveUserTabIfPresent(ctx);
      }),
  };
}
