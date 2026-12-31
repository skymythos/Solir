import { approvalStatus } from "@solir/protocol";
import type { TrayStatusSnapshot } from "@solir/native-spec";
import {
  focusedTerminalCommand,
  resolveWorkspaceTabCommand,
  type WorkspaceTabCommand,
} from "@solir/ui-react";
import type { StaveObjectGraph } from "@solir/stave";
import { getTauriInternals, listenHost } from "./tauriNativeModules";
import { buildTrayStatusSnapshot } from "./trayProjection";

type ParsedHostEvent =
  | {
      readonly type: "theme";
      readonly shouldUseDarkColors: boolean;
      readonly themeSource: "system" | "light" | "dark";
    }
  | { readonly type: "accentColor"; readonly accentColorHex: string }
  | { readonly type: "menuAction"; readonly action: string }
  | { readonly type: "detachedTabClosed"; readonly tabId: string }
  | { readonly type: "overlayPromptSubmit"; readonly prompt: string };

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
  const state = graph.getState();
  const pending = Object.values(state.approvalsById).find(
    (item) => item.status === approvalStatus.pending
  );
  if (!pending) return;
  void graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "chat" });
  const sessionId = pending.sessionId.trim();
  const target = state.sessions.find(
    (item) =>
      item.id === sessionId && !item.archived && !item.sshHostId && item.executionEnv !== "remote"
  );
  if (target && !target.parentSessionId && state.activeSessionId !== target.id) {
    void graph.dispatcher.dispatch({ kind: "session.select", sessionId: target.id });
  }
  void graph.dispatcher.dispatch({ kind: "approval.openModal", approvalId: pending.id });
}

function dispatchTabCommand(graph: StaveObjectGraph, command: WorkspaceTabCommand) {
  const intent = resolveWorkspaceTabCommand(command, graph.getState());
  if (intent === "close-window") return true;
  if (intent) void graph.dispatcher.dispatch(intent);
  return false;
}

function dispatchMenuAction(graph: StaveObjectGraph, action: string): void {
  const dispatch = graph.dispatcher.dispatch;
  const handlers: Readonly<Record<string, () => void>> = {
    "command-palette": () => {
      if (focusedTerminalCommand("clear")) return;
      void dispatch({ kind: "ui.setSpotlight", open: !graph.getState().spotlightOpen });
    },
    "new-thread": () => void dispatch({ kind: "session.create" }),
    "new-terminal": () => {
      void dispatch({ kind: "ui.setWorkbenchTab", tab: "terminal" });
      const { activeSessionId, activeProjectId, sessions } = graph.getState();
      const session = sessions.find((s) => s.id === activeSessionId && !s.archived);
      if (activeProjectId && session?.projectId === activeProjectId && session.worktreePath)
        void dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    },
    "toggle-sidebar": () => void dispatch({ kind: "ui.toggleSidebar" }),
    "toggle-inspector": () => void dispatch({ kind: "ui.toggleWorkbench" }),
    "toggle-terminal": () => toggleWorkbenchOrSwitch(graph, "terminal"),
    "toggle-browser": () => toggleWorkbenchOrSwitch(graph, "browser"),
    "cycle-layout": () => void dispatch({ kind: "workspace.cycleLayoutMode" }),
    "new-tab": () => {
      if (focusedTerminalCommand("create")) return;
      dispatchTabCommand(graph, "new-tab");
    },
    "full-view": () => dispatchTabCommand(graph, "full-view"),
    "close-other-tabs": () => dispatchTabCommand(graph, "close-other-tabs"),
    "reopen-closed-tab": () => dispatchTabCommand(graph, "reopen-closed-tab"),
    "toggle-files": () => dispatchTabCommand(graph, "toggle-files"),
    "toggle-changes": () => dispatchTabCommand(graph, "toggle-changes"),
    "open-review": () => dispatchTabCommand(graph, "open-review"),
    "open-approvals": () => dispatchOpenApprovals(graph),
    "open-settings": () => void dispatch({ kind: "nav.setTab", tab: "settings" }),
  };
  handlers[action]?.();
}

function handleDetachedTabClosed(graph: StaveObjectGraph, tabId: string): void {
  void graph.dispatcher.dispatch({ kind: "window.setTabDetached", detached: false, tabId });
}

function handleOverlayPromptSubmit(graph: StaveObjectGraph, prompt: string): void {
  const state = graph.getState();
  void graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "chat" });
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
    isolated: true,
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
  dispatchMenuAction(graph, parsed.action);
}

function subscribeHostWorkSync(
  graph: StaveObjectGraph,
  reportWork: ((activeRuns: number, activePtys: number) => void) | undefined,
  updateTray: ((snapshot: TrayStatusSnapshot) => void) | null
): () => void {
  if (typeof reportWork !== "function" && updateTray === null) return noop;
  let lastRuns = -1;
  let lastPtys = -1;
  let lastTrayKey = "";
  const syncCounts = () => {
    const st = graph.getState();
    const snapshot = buildTrayStatusSnapshot(st);
    const ptys = Object.values(st.ptySessionsById).filter((p) => p.running).length;
    if (
      typeof reportWork === "function" &&
      (snapshot.activeRuns !== lastRuns || ptys !== lastPtys)
    ) {
      reportWork(snapshot.activeRuns, ptys);
    }
    const trayKey = JSON.stringify(snapshot);
    if (updateTray !== null && trayKey !== lastTrayKey) {
      updateTray(snapshot);
      lastTrayKey = trayKey;
    }
    lastRuns = snapshot.activeRuns;
    lastPtys = ptys;
  };
  syncCounts();
  return graph.subscribe(syncCounts);
}

export function attachTauriHostSurface(graph: StaveObjectGraph): () => void {
  const tauri = getTauriInternals();
  if (!tauri) return noop;
  const detachHostEvents = listenHost("host-event", (event) =>
    handleHostSurfaceEvent(graph, event)
  );
  const detachClose = listenHost("close-tab", (request) => {
    if (!isRecord(request) || request.closeWindow !== false) return;
    request.closeWindow = dispatchTabCommand(graph, "close-tab");
  });
  const detachStatusSync = subscribeHostWorkSync(
    graph,
    (activeRuns, activePtys) => {
      void tauri.invoke("report_work", { activeRuns, activePtys });
    },
    (snapshot) => {
      void tauri.invoke("update_tray", {
        activeRuns: snapshot.activeRuns,
        pendingApprovals: snapshot.pendingApprovals,
        recentSessions: snapshot.recentSessions,
      });
    }
  );
  return () => {
    detachHostEvents();
    detachClose();
    detachStatusSync();
  };
}
