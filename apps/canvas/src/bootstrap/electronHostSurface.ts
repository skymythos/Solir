import type { StaveObjectGraph } from "@solir/stave";
import { getElectronBridge } from "./electronNativeModules";

type ParsedHostEvent =
  | {
      readonly type: "theme";
      readonly shouldUseDarkColors: boolean;
      readonly themeSource: "system" | "light" | "dark";
    }
  | { readonly type: "accentColor"; readonly accentColorHex: string }
  | { readonly type: "menuAction"; readonly action: string }
  | { readonly type: "detachedTabClosed"; readonly tabId: string }
  | { readonly type: "overlayPromptSubmit"; readonly prompt: string }
  | { readonly type: "connectorDeepLink"; readonly url: string };

let overlayPromptSeq = 0;

function noop(): void {}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function parseThemeSource(raw: unknown): "system" | "light" | "dark" {
  if (raw === "light" || raw === "dark") return raw;
  return "system";
}

function parseDelightHostEvent(raw: Record<string, unknown>): ParsedHostEvent | null {
  if (raw.type === "detachedTabClosed" && typeof raw.tabId === "string" && raw.tabId.trim()) {
    return { type: "detachedTabClosed", tabId: raw.tabId.trim() };
  }
  if (raw.type === "overlayPromptSubmit" && typeof raw.prompt === "string" && raw.prompt.trim()) {
    return { type: "overlayPromptSubmit", prompt: raw.prompt.trim() };
  }
  if (raw.type === "connectorDeepLink" && typeof raw.url === "string" && raw.url.trim()) {
    return { type: "connectorDeepLink", url: raw.url.trim() };
  }
  return null;
}

function parseHostEvent(raw: unknown): ParsedHostEvent | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  if (raw.type === "theme") {
    return {
      type: "theme",
      shouldUseDarkColors: raw.shouldUseDarkColors === true,
      themeSource: parseThemeSource(raw.themeSource),
    };
  }
  if (raw.type === "accentColor" && typeof raw.accentColorHex === "string") {
    return { type: "accentColor", accentColorHex: raw.accentColorHex };
  }
  if (raw.type === "menuAction" && typeof raw.action === "string") {
    return { type: "menuAction", action: raw.action };
  }
  return parseDelightHostEvent(raw);
}

function toggleWorkbenchOrSwitch(graph: StaveObjectGraph, tab: "terminal" | "browser"): void {
  const state = graph.getState();
  if (state.workbenchOpen && state.workbenchTab === tab) {
    void graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
    return;
  }
  void graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab });
}

function dispatchOpenApprovals(graph: StaveObjectGraph): void {
  void graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "review" });
  const pending = Object.values(graph.getState().approvalsById).find((a) => a.status === "pending");
  if (pending) {
    void graph.dispatcher.dispatch({ kind: "approval.openModal", approvalId: pending.id });
  }
}

function dispatchMenuAction(graph: StaveObjectGraph, action: string): void {
  const state = graph.getState();
  const dispatch = graph.dispatcher.dispatch;
  const handlers: Readonly<Record<string, () => void>> = {
    "command-palette": () => void dispatch({ kind: "ui.setSpotlight", open: !state.spotlightOpen }),
    "new-thread": () => void dispatch({ kind: "session.create" }),
    "new-terminal": () => {
      void dispatch({ kind: "ui.setWorkbenchTab", tab: "terminal" });
      if (!state.activePtySessionId) void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    },
    "toggle-sidebar": () => void dispatch({ kind: "ui.toggleSidebar" }),
    "toggle-inspector": () => void dispatch({ kind: "ui.toggleWorkbench" }),
    "toggle-terminal": () => toggleWorkbenchOrSwitch(graph, "terminal"),
    "toggle-browser": () => toggleWorkbenchOrSwitch(graph, "browser"),
    "cycle-layout": () => void dispatch({ kind: "workspace.cycleLayoutMode" }),
    "reopen-closed-tab": () => void dispatch({ kind: "workspaceTab.undoClose" }),
    "open-review": () => void dispatch({ kind: "ade.selectDestination", destination: "review" }),
    "open-approvals": () => dispatchOpenApprovals(graph),
    "mode-chat": () => void dispatch({ kind: "ade.setMode", mode: "chat" }),
    "mode-code": () => void dispatch({ kind: "ade.setMode", mode: "code" }),
    "open-settings": () => void dispatch({ kind: "ui.setSettingsDialog", open: true }),
    "reload-view": () => {
      if (typeof window !== "undefined") window.location.reload();
    },
  };
  handlers[action]?.();
}

function handleDetachedTabClosed(graph: StaveObjectGraph, tabId: string): void {
  void graph.dispatcher.dispatch({ kind: "window.markDetachedClosed", tabId });
  const state = graph.getState();
  let layoutMode = state.workspaceLayoutMode;
  if (layoutMode === "chat") layoutMode = "split";
  if (!state.workspaceTabs.some((tab) => tab.id === tabId)) {
    const closed = state.closedTabUndoStack.find((tab) => tab.id === tabId);
    if (closed) {
      void graph.dispatcher.dispatch({
        kind: "workspaceTab.upsert",
        tab: { ...closed },
        activate: true,
        layoutMode,
      });
      return;
    }
  }
  void graph.dispatcher.dispatch({ kind: "workspaceTab.select", tabId, layoutMode });
}

function handleOverlayPromptSubmit(graph: StaveObjectGraph, prompt: string): void {
  const state = graph.getState();
  void graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "home" });
  const sessionId = state.activeSessionId.trim();
  if (!sessionId) {
    void graph.dispatcher.dispatch({
      kind: "composer.seedDraft",
      text: prompt,
      switchToChat: true,
    });
    return;
  }
  overlayPromptSeq += 1;
  void graph.dispatcher.dispatch({
    kind: "chat.send",
    sessionId,
    prompt,
    cli: state.selectedCli,
    model: state.selectedModel,
    effort: state.selectedEffort,
    idempotencyKey: `overlay-${Date.now()}-${overlayPromptSeq}`,
  });
}

function applyThemeEvent(
  graph: StaveObjectGraph,
  ev: Extract<ParsedHostEvent, { readonly type: "theme" }>
): void {
  if (typeof document === "undefined") return;
  let scheme = "light";
  if (ev.shouldUseDarkColors) scheme = "dark";
  document.documentElement.dataset.solirSystemTheme = scheme;
  if (graph.getState().themePreference === "system") {
    document.documentElement.dataset.theme = scheme;
  }
}

function applyElectronDocumentAttributes(hasNativeGlass: boolean, platform: string): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.solirHost = "electron";
  root.dataset.solirPlatform = platform;
  delete root.dataset.solirNativeChrome;
  if (platform === "macos") root.dataset.solirImmersive = "macos";
  if (hasNativeGlass && platform === "macos") {
    root.dataset.solirNativeGlass = "macos";
    return;
  }
  delete root.dataset.solirNativeGlass;
}

function handleHostSurfaceEvent(graph: StaveObjectGraph, rawEvent: unknown): void {
  const parsed = parseHostEvent(rawEvent);
  if (!parsed) return;
  if (parsed.type === "theme") return applyThemeEvent(graph, parsed);
  if (parsed.type === "accentColor") {
    if (typeof document !== "undefined" && /^#[0-9a-fA-F]{6}$/.test(parsed.accentColorHex)) {
      document.documentElement.style.setProperty("--solir-accent-color", parsed.accentColorHex);
    }
    return;
  }
  if (parsed.type === "detachedTabClosed") return handleDetachedTabClosed(graph, parsed.tabId);
  if (parsed.type === "overlayPromptSubmit") return handleOverlayPromptSubmit(graph, parsed.prompt);
  if (parsed.type === "connectorDeepLink") {
    void graph.dispatcher.dispatch({ kind: "connector.openDeepLink", url: parsed.url });
    return;
  }
  dispatchMenuAction(graph, parsed.action);
}

function readTrayUpdater(
  bridge: unknown
): ((activeRuns: number, pendingApprovals: number) => void) | null {
  if (!isRecord(bridge) || !isRecord(bridge.desktopDelight)) return null;
  const fn = bridge.desktopDelight.updateTrayStatus;
  if (typeof fn !== "function") return null;
  return (activeRuns: number, pendingApprovals: number) => {
    (fn as (runs: number, approvals: number) => void)(activeRuns, pendingApprovals);
  };
}

function subscribeHostWorkSync(
  graph: StaveObjectGraph,
  reportWork: ((activeRuns: number, activePtys: number) => void) | undefined,
  updateTray: ((activeRuns: number, pendingApprovals: number) => void) | null
): () => void {
  if (typeof reportWork !== "function" && updateTray === null) return noop;
  let lastRuns = -1;
  let lastPtys = -1;
  let lastApprovals = -1;
  const syncCounts = () => {
    const st = graph.getState();
    const runs = Object.values(st.streamingBySession).filter(Boolean).length;
    const ptys = Object.values(st.ptySessionsById).filter((p) => p.running).length;
    const approvals = Object.values(st.approvalsById).filter((a) => a.status === "pending").length;
    if (typeof reportWork === "function" && (runs !== lastRuns || ptys !== lastPtys)) {
      reportWork(runs, ptys);
    }
    if (updateTray !== null && (runs !== lastRuns || approvals !== lastApprovals)) {
      updateTray(runs, approvals);
    }
    lastRuns = runs;
    lastPtys = ptys;
    lastApprovals = approvals;
  };
  syncCounts();
  return graph.subscribe(syncCounts);
}

export function attachElectronHostSurface(graph: StaveObjectGraph): () => void {
  const bridge = getElectronBridge();
  if (!bridge) return noop;
  applyElectronDocumentAttributes(bridge.hasNativeGlass === true, bridge.platform);

  let detachHostEvents: () => void = noop;
  if (typeof bridge.hostEvents?.onEvent === "function") {
    detachHostEvents = bridge.hostEvents.onEvent((rawEvent) =>
      handleHostSurfaceEvent(graph, rawEvent)
    );
  }
  const detachStatusSync = subscribeHostWorkSync(
    graph,
    bridge.reportActiveWork,
    readTrayUpdater(bridge)
  );
  return () => {
    detachHostEvents();
    detachStatusSync();
  };
}
