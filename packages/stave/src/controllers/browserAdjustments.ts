import { agentControlledPage } from "../types/browserPage";
import { allowedChanges } from "../types/browserStyle";
import type { BrowserAnnotationItem } from "../state/viewTypes";
import type { IntentByKind } from "../intents/types";
import type { ControllerContext } from "./types";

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
      editing: item.editing,
      style: item.draftStyle ?? item.style,
    }))
    .filter((pin) => pin.tabId === tabId);
  void bridge.invoke({ op: "syncAnnotationPins", tabId, pins }).catch(() => null);
}

const HIDE_MARKERS = "browser-hide-markers";

export function restoreVisibility(ctx: ControllerContext, tabId: string) {
  if (!ctx.store.getState().browserMarkersHidden) return;
  void ctx.native.desktop.browser
    ?.invoke({ op: "pageAction", tabId, command: { action: "hideMarkers" } })
    .catch(() => ctx.showToast(ctx.i18n.t("web:page.preferenceError")));
}

export function readHiddenMarkers(ctx: ControllerContext) {
  return ctx.native.storage.getString(HIDE_MARKERS) === "1";
}

export function setHiddenMarkers(ctx: ControllerContext, hidden: boolean) {
  ctx.store.setState({ browserMarkersHidden: hidden });
  const next = String(Number(hidden));
  try {
    ctx.native.storage.setString(HIDE_MARKERS, next);
    if (ctx.native.storage.getString(HIDE_MARKERS) === next) return;
  } catch {
    return ctx.showToast(ctx.i18n.t("web:page.preferenceError"));
  }
  ctx.showToast(ctx.i18n.t("web:page.preferenceError"));
}

function update(
  ctx: ControllerContext,
  item: BrowserAnnotationItem,
  changes: Partial<BrowserAnnotationItem>
) {
  ctx.store.setState((state) => ({
    browserAnnotations: state.browserAnnotations.map((current) => {
      if (current !== item) return current;
      return { ...current, ...changes };
    }),
  }));
}

export function adjustAnnotation(
  ctx: ControllerContext,
  intent: IntentByKind<"browser.adjustAnnotation">
) {
  const state = ctx.store.getState();
  const item = state.browserAnnotations.find((note) => note.id === intent.id);
  if (!item?.editing || !item.basis || item.tabId !== state.activeBrowserTabId) return;
  if (
    !state.browserAnnotationMode ||
    state.browserAnnotationExit ||
    !allowedChanges(item.basis, intent.style)
  )
    return;
  if (
    !state.browserTabs.some(
      (tab) => tab.tabId === item.tabId && !agentControlledPage(tab) && !tab.suspended
    )
  )
    return;
  update(ctx, item, { draftStyle: intent.style, adjusting: intent.adjusting });
  syncAnnotationPinsForTab(ctx, item.tabId);
}

export function editComment(
  ctx: ControllerContext,
  intent: IntentByKind<"browser.updateAnnotationComment">
) {
  const item = ctx.store.getState().browserAnnotations.find((note) => note.id === intent.id);
  if (!item) return;
  if (intent.draft) return update(ctx, item, { draft: intent.comment, editing: true });
  let style = item.draftStyle ?? item.style,
    comment = intent.comment;
  if (intent.cancel) {
    style = item.style;
    comment = item.comment;
  }
  update(ctx, item, {
    draft: undefined,
    editing: false,
    adjusting: false,
    draftStyle: undefined,
    style,
    comment,
  });
  syncAnnotationPinsForTab(ctx, item.tabId);
}
