import type { StaveObjectGraph } from "@solir/stave";
import { getElectronBridge } from "./electronNativeModules";

type ParsedHostEvent =
  | {
      readonly type: "theme";
      readonly shouldUseDarkColors: boolean;
      readonly themeSource: "system" | "light" | "dark";
    }
  | { readonly type: "accentColor"; readonly accentColorHex: string }
  | { readonly type: "menuAction"; readonly action: string };

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function parseThemeSource(raw: unknown): "system" | "light" | "dark" {
  if (raw === "light" || raw === "dark") return raw;
  return "system";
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
  return null;
}

function dispatchMenuAction(graph: StaveObjectGraph, action: string): void {
  const state = graph.getState();
  const handlers: Readonly<Record<string, () => void>> = {
    "command-palette": () => {
      void graph.dispatcher.dispatch({ kind: "ui.setSpotlight", open: !state.spotlightOpen });
    },
    "new-thread": () => {
      void graph.dispatcher.dispatch({ kind: "session.create" });
    },
    "new-terminal": () => {
      void graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "terminal" });
      if (!state.activePtySessionId) {
        void graph.dispatcher.dispatch({ kind: "pty.spawn", profile: "sandboxed" });
      }
    },
    "toggle-terminal": () => {
      if (state.workbenchOpen && state.workbenchTab === "terminal") {
        void graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
        return;
      }
      void graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "terminal" });
    },
    "toggle-browser": () => {
      if (state.workbenchOpen && state.workbenchTab === "browser") {
        void graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
        return;
      }
      void graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "browser" });
    },
    "cycle-layout": () => {
      void graph.dispatcher.dispatch({ kind: "workspace.cycleLayoutMode" });
    },
    "reopen-closed-tab": () => {
      void graph.dispatcher.dispatch({ kind: "workspaceTab.undoClose" });
    },
    "open-review": () => {
      void graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "review" });
    },
    "mode-chat": () => {
      void graph.dispatcher.dispatch({ kind: "ade.setMode", mode: "chat" });
    },
    "mode-code": () => {
      void graph.dispatcher.dispatch({ kind: "ade.setMode", mode: "code" });
    },
    "open-settings": () => {
      void graph.dispatcher.dispatch({ kind: "ui.setSettingsDialog", open: true });
    },
    "reload-view": () => {
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    },
  };
  handlers[action]?.();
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

export function attachElectronHostSurface(graph: StaveObjectGraph): () => void {
  const bridge = getElectronBridge();
  if (!bridge) return () => {};

  if (typeof document !== "undefined") {
    document.documentElement.dataset.solirHost = "electron";
    document.documentElement.dataset.solirPlatform = bridge.platform;
    if (bridge.platform === "macos") {
      document.documentElement.dataset.solirImmersive = "macos";
    }
  }

  if (typeof bridge.hostEvents?.onEvent !== "function") {
    return () => {};
  }

  return bridge.hostEvents.onEvent((rawEvent) => {
    const parsed = parseHostEvent(rawEvent);
    if (!parsed) return;
    if (parsed.type === "theme") {
      applyThemeEvent(graph, parsed);
      return;
    }
    if (parsed.type === "accentColor") {
      if (typeof document !== "undefined" && /^#[0-9a-fA-F]{6}$/.test(parsed.accentColorHex)) {
        document.documentElement.style.setProperty("--solir-accent-color", parsed.accentColorHex);
      }
      return;
    }
    dispatchMenuAction(graph, parsed.action);
  });
}
