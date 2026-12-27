import { manageBrowser } from "./browserManagement";
import { readHiddenMarkers, setHiddenMarkers } from "./browserAdjustments";
import { DEFAULT_DEVICE_KEY } from "../types/browserDevices";
import type { BrowserPageAction } from "../types/browserActions";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { parseLibrary, LIBRARY_STORAGE_KEY, updateLibrary } from "../state/browserLibrary";
import type { LibraryEdit } from "../types/bookmarks";
import { currentWebDocument } from "../types/browserPage";
import type { BrowserSlotTab } from "../state/types";
import { parseBrowserBridgeResponse } from "../types/browserSlotParsers";
import type { ControllerContext } from "./types";

export type BrowserTools = Pick<
  ParsedIntentRegistry,
  "browser.library" | "browser.pageAction" | "browser.deviceDefault" | "browser.manage"
>;

function persist(ctx: ControllerContext, key: string, value: string) {
  try {
    const { storage } = ctx.native;
    storage.setString(key, value);
    return storage.getString(key) === value;
  } catch {
    return false;
  }
}

function libraryEdit(ctx: ControllerContext, edit: LibraryEdit) {
  const previous = ctx.store.getState().browserLibrary;
  const next = updateLibrary(previous, edit);
  if (!next) return ctx.showToast(ctx.i18n.t("web:page.libraryFailure"));
  if (edit.action !== "forget") {
    const { entries, bar } = next;
    if (!persist(ctx, LIBRARY_STORAGE_KEY, JSON.stringify({ entries, bar })))
      return ctx.showToast(ctx.i18n.t("web:page.libraryFailure"));
  }
  ctx.store.setState({ browserLibrary: next });
}

function setFind(ctx: ControllerContext, id: string, find: BrowserSlotTab["find"]) {
  ctx.store.setState((state) => ({
    browserTabs: state.browserTabs.map((tab) => {
      if (tab.tabId !== id) return tab;
      if (find?.status === "failed" && tab.find?.requestId !== find.requestId) return tab;
      return { ...tab, find };
    }),
  }));
}

function applyZoom(tab: BrowserSlotTab, command: BrowserPageAction): BrowserSlotTab {
  switch (command.action) {
    case "pauseMedia":
      return { ...tab, mediaPaused: true };
    case "resumeMedia":
      return { ...tab, mediaPaused: false };
    case "zoom":
      return { ...tab, zoom: command.factor };
    default:
      return tab;
  }
}

function allowed(tab: BrowserSlotTab | undefined, command: BrowserPageAction) {
  if (!tab || tab.suspended) return false;
  if (command.action !== "openExternal" && command.action !== "print") return true;
  return currentWebDocument(tab) === command.url;
}
async function runPageAction(ctx: ControllerContext, tabId: string, command: BrowserPageAction) {
  const state = ctx.store.getState();
  const bridge = ctx.native.desktop.browser;
  if (!bridge || tabId !== state.activeBrowserTabId) return;
  if (
    !allowed(
      state.browserTabs.find((tab) => tab.tabId === tabId),
      command
    )
  )
    return;
  if (command.action === "find")
    setFind(ctx, tabId, { requestId: command.requestId, status: "pending" });
  if (command.action === "clearFind") setFind(ctx, tabId, undefined);
  const raw = await bridge.invoke({ op: "pageAction", tabId, command }).catch(() => null);
  handlePageResult(ctx, tabId, command, raw);
}

function handlePageResult(
  ctx: ControllerContext,
  tabId: string,
  command: BrowserPageAction,
  raw: unknown
) {
  const current = ctx.store.getState();
  const parsed = parseBrowserBridgeResponse(raw, current.browserTabs);
  if (!parsed.ok) {
    if (command.action === "find")
      return setFind(ctx, tabId, { requestId: command.requestId, status: "failed" });
    if (tabId === current.activeBrowserTabId) ctx.showToast(ctx.i18n.t("web:page.failed"));
    return;
  }
  if (command.action === "hideMarkers" || command.action === "showMarkers")
    return setHiddenMarkers(ctx, command.action === "hideMarkers");
  if (!["zoom", "pauseMedia", "resumeMedia"].includes(command.action)) return;
  ctx.store.setState({
    browserTabs: current.browserTabs.map((tab) => {
      if (tab.tabId !== tabId) return tab;
      return applyZoom(tab, command);
    }),
  });
}

export function browserTools(ctx: ControllerContext): BrowserTools {
  try {
    if (readHiddenMarkers(ctx)) ctx.store.setState({ browserMarkersHidden: true });
    const device = ctx.native.storage.getString(DEFAULT_DEVICE_KEY);
    if (device === "1") ctx.store.setState({ browserDeviceDefault: true });
    const data = ctx.native.storage.getString(LIBRARY_STORAGE_KEY);
    if (data) ctx.store.setState({ browserLibrary: parseLibrary(data) });
  } catch {
    ctx.showToast(ctx.i18n.t("web:page.libraryFailure"));
  }
  return {
    "browser.deviceDefault": ({ enabled }) => {
      if (!persist(ctx, DEFAULT_DEVICE_KEY, String(Number(enabled))))
        return ctx.showToast(ctx.i18n.t("web:page.preferenceError"));
      ctx.store.setState({ browserDeviceDefault: enabled });
    },
    "browser.manage": ({ tabId, command }) => manageBrowser(ctx, tabId, command),
    "browser.library": ({ edit }) => libraryEdit(ctx, edit),
    "browser.pageAction": ({ tabId, command }) => runPageAction(ctx, tabId, command),
  };
}
