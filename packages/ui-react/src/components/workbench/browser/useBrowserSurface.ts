import { useWebProfile } from "./useWebProfile";
import { useLibrary, type Panel } from "./useBrowserLibrary";
import { useRef, useState, useCallback } from "react";
import {
  browserLimits,
  currentWebDocument,
  type BrowserPageAction,
  type BrowserPartitionMode,
  type BrowserSlotTab,
} from "@solir/stave";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { useToolKeys, useToolView } from "../../ui/ToolChrome";
import { useDevice } from "./useDevice";
import { useToolFind } from "../../ui/ToolFind";

export interface BrowserProps {
  tab: BrowserSlotTab | null;
  preferred: BrowserPartitionMode;
}
function retryActor(agent: boolean) {
  if (agent) return "agent";
  return "user";
}

function displayTab(tab: BrowserSlotTab | null) {
  if (!tab?.failure) return tab;
  return { ...tab, url: tab.failure.url, title: tab.failure.host };
}

function usePageActions({ tab: active, preferred }: BrowserProps) {
  const tab = displayTab(active);

  const documentUrl = currentWebDocument(tab);
  const dispatch = useDispatch();
  const { options, adjust } = useToolView();
  const address = useRef<HTMLInputElement | null>(null);
  const mode = tab?.mode ?? preferred;
  const tabId = tab?.tabId;
  const command = useCallback(
    (value: BrowserPageAction) => {
      if (tabId) void dispatch({ kind: "browser.pageAction", tabId, command: value });
    },
    [dispatch, tabId]
  );
  function documentAction(action: "openExternal" | "print") {
    if (documentUrl) command({ action, url: documentUrl });
  }
  function go(url: string, newTab = false, targetMode = mode) {
    if (!tabId || newTab) return void dispatch({ kind: "browser.openTab", url, mode: targetMode });
    void dispatch({ kind: "browser.navigate", tabId, url });
  }
  function reload(force = false) {
    if (!tab) return;
    if (tab.failure)
      return void dispatch({
        kind: "browser.navigate",
        tabId,
        url: tab.failure.url,
        actor: retryActor(tab.failure.agent),
      });
    if (force) return command({ action: "reloadFromOrigin" });
    if (tab.isLoading) return command({ action: "stopLoading" });
    void dispatch({ kind: "browser.reload", tabId });
  }
  function navigate(back: boolean) {
    if (back && tab?.canGoBack) return void dispatch({ kind: "browser.goBack", tabId });
    if (!back && tab?.canGoForward) void dispatch({ kind: "browser.goForward", tabId });
  }
  function zoom(delta = 0) {
    let factor = 1;
    if (delta)
      factor = Math.min(
        browserLimits.maximumZoom,
        Math.max(browserLimits.minimumZoom, Math.round(((tab?.zoom ?? 1) + delta) * 100) / 100)
      );
    command({ action: "zoom", factor });
  }
  function copy(text: string) {
    void dispatch({ kind: "ui.copyText", text, label: text });
  }
  return {
    options,
    adjust,
    tab,
    mode,
    address,
    documentAction,
    documentUrl,
    command,
    go,
    reload,
    navigate,
    zoom,
    dispatch,
    copy,
  };
}

type PageActions = ReturnType<typeof usePageActions>;

function usePageFind(m: PageActions) {
  const find = useToolFind();
  function query(flags = find.flags, backwards = false) {
    if (!flags.query) return m.command({ action: "clearFind" });
    const { sensitive } = flags;
    m.command({
      action: "find",
      query: flags.query.slice(0, browserLimits.queryChars),
      backwards,
      sensitive,
      requestId: globalThis.crypto.randomUUID(),
    });
  }
  function showFind() {
    if (!m.tab || m.tab.webKit === false) return;
    find.show();
    if (find.flags.query) query();
  }
  function closeFind() {
    if (!find.open) return;
    find.close();
    m.command({ action: "clearFind" });
  }
  function change(patch: Partial<typeof find.flags>) {
    find.change(patch);
    query({ ...find.flags, ...patch });
  }
  return {
    find: { ...find, change },
    showFind,
    closeFind,
    step: (delta: number) => query(find.flags, delta < 0),
  };
}

function useBrowserModel(props: BrowserProps) {
  const m = usePageActions(props);
  const device = useDevice(m);
  const lib = useLibrary(m.tab);
  const controls = useWebProfile(m.tab);
  const search = usePageFind(m);
  const annotation = useSlice((s) => s.browserAnnotationMode && !!s.activeBrowserTabId);
  const [bottom, dock] = useState(false);
  function panel(next: Panel) {
    search.closeFind();
    lib.setPanel(next);
  }
  function open(url: string, newTab = false, mode = m.mode) {
    panel(null);
    m.go(url, newTab, mode);
  }
  function annotate() {
    if (m.tab?.failure && !annotation) return;
    panel(null);
    void m.dispatch({
      kind: "browser.setAnnotationMode",
      enabled: !annotation,
      tabId: m.tab?.tabId,
    });
  }
  function toggleDevice() {
    panel(null);
    m.adjust({ previewEnabled: !device.enabled });
  }
  function confirmAction() {
    const value = lib.confirmation;
    if (!value) return;
    lib.confirm(null);
    if (value === "cache") return m.command({ action: "clearCache" });
    if (value === "history") return lib.apply({ action: "forget", url: "" });
    if (value === "notes") return void m.dispatch({ kind: "browser.clearAnnotations" });
    lib.apply({ action: "remove", id: value.id });
  }
  return {
    ...m,
    ...lib,
    controls,
    ...search,
    annotation,
    bottom,
    dock,
    annotate,
    open,
    panelView: panel,
    toggleDevice,
    device,
    confirmAction,
  };
}

type BrowserModel = ReturnType<typeof useBrowserModel>;

function runShortcut(m: BrowserModel, key: string, shift: boolean) {
  const commands: Record<string, () => void> = {
    l: () => {
      m.address.current?.focus();
      m.address.current?.select();
    },
    j: () => {
      if (m.controls.allowed) m.panelView("downloads");
    },
    p: () => m.documentAction("print"),
    f: m.showFind,
    d: m.favorite,
    r: () => m.reload(shift),
    g: () => m.step(1 - 2 * Number(shift)),
    "+": () => m.zoom(0.1),
    "=": () => m.zoom(0.1),
    "-": () => m.zoom(-0.1),
    "0": () => m.zoom(),
    "[": () => m.navigate(true),
    "]": () => m.navigate(false),
    ".": m.annotate,
  };
  if (!Object.hasOwn(commands, key)) return false;
  if (shift && !["g", "r", "+", "=", "."].includes(key)) return false;
  if (key === "." && !shift) return false;
  if (key === "g" && !m.find.open) return false;
  commands[key]?.();
  return true;
}

function handleKey(m: BrowserModel, key: string, shift: boolean) {
  if (!m.tab && key !== "l") return false;
  if (m.panel && key !== "l") return false;
  if (m.annotation && key !== ".") return false;
  return runShortcut(m, key, shift);
}

export function useBrowserSurface(props: BrowserProps) {
  const m = useBrowserModel(props);
  const keys = useToolKeys((event) => {
    if (event.altKey || !(event.ctrlKey || event.metaKey)) return false;
    if (event.code === "Period") return handleKey(m, ".", event.shiftKey);
    return handleKey(m, event.key.toLowerCase(), event.shiftKey);
  });
  const native = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const data = event.detail;
    if (data?.type === "shortcut" && data.tabId === m.tab?.tabId)
      handleKey(m, data.key, data.shift);
  };
  const attach = (node: HTMLDivElement | null) => {
    if (!node) return;
    const detach = keys(node);
    window.addEventListener("solir:browser-event", native);
    return () => {
      detach?.();
      window.removeEventListener("solir:browser-event", native);
    };
  };
  return { ...m, attach };
}

export type BrowserSurface = ReturnType<typeof useBrowserSurface>;
