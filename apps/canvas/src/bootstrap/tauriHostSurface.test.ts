import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import * as ui from "@solir/ui-react";
import { createObjectGraph } from "@solir/stave";
import { createDevNativeModules } from "./devNativeModules";
import { attachTauriHostSurface } from "./tauriHostSurface";
import { createWebViewDomHelpers } from "./webviewDomHelpers";

function setup() {
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke: vi.fn(async () => undefined) });
  const graph = createObjectGraph({
    native: createDevNativeModules(createWebViewDomHelpers()),
    windowId: null,
    capabilities: {
      supportsNativeLiquidGlass: false,
      supportsLocalPty: true,
      supportsFilePicker: false,
      supportsP2PDirect: false,
      supportsSystemKeychain: false,
      prefersReducedTransparency: false,
      prefersReducedMotion: false,
      viewportClass: "wide",
    },
  });
  const detach = attachTauriHostSurface(graph);
  return {
    state: graph.getState,
    dispatch: graph.dispatcher.dispatch,
    dispose() {
      detach();
      graph.dispose();
    },
  };
}

function menu(action: string) {
  window.dispatchEvent(
    new CustomEvent("solir:host-event", { detail: { type: "menuAction", action } })
  );
}

function requestClose() {
  const detail = { closeWindow: false };
  window.dispatchEvent(new CustomEvent("solir:close-tab", { detail }));
  return detail.closeWindow;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("workspace menu on the main canvas", () => {
  it("prefers terminal creation and clear when the native menu targets a focused PTY", () => {
    const { state, dispose } = setup();
    try {
      const terminal = vi.spyOn(ui, "focusedTerminalCommand").mockReturnValue(true);
      menu("new-tab");
      menu("command-palette");
      expect(terminal.mock.calls).toEqual([["create"], ["clear"]]);
      expect(state().workspaceTabs).toHaveLength(0);
      expect(state().spotlightOpen).toBe(false);
      terminal.mockReturnValue(false);
      menu("command-palette");
      expect(state().spotlightOpen).toBe(true);
    } finally {
      dispose();
    }
  });

  it("routes New Tab to the launcher and closes the tab before asking to close the window", () => {
    const { state, dispose } = setup();
    try {
      menu("new-tab");
      expect(state().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab"]);
      expect(state().ptySessionsById).toEqual({});
      const active = state().activeWorkspaceTabId;
      expect(requestClose()).toBe(false);
      expect(state().workspaceTabs).toHaveLength(0);
      expect(requestClose()).toBe(true);
      menu("reopen-closed-tab");
      expect(state().activeWorkspaceTabId).toBe(active);
    } finally {
      dispose();
    }
    expect(requestClose()).toBe(false);
  });

  it("opens a single full-view launcher from chat and restores split on the next invocation", () => {
    const { state, dispose } = setup();
    try {
      menu("full-view");
      expect(state().workspaceLayoutMode).toBe("full");
      expect(state().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab"]);
      const active = state().activeWorkspaceTabId;
      menu("full-view");
      expect(state().workspaceLayoutMode).toBe("split");
      expect(state().activeWorkspaceTabId).toBe(active);
    } finally {
      dispose();
    }
  });

  it("keeps the pinned file tab, reuses review and toggles only the selected surface", async () => {
    const { state, dispatch, dispose } = setup();
    try {
      menu("toggle-files");
      expect(state().workbenchTab).toBe("files");
      const tabId = state().activeWorkspaceTabId;
      await dispatch({ kind: "workspaceTab.setPinned", tabId, pinned: true });
      menu("new-tab");
      menu("open-review");
      const active = state().activeWorkspaceTabId;
      menu("open-review");
      expect(state().workbenchTab).toBe("diff");
      expect(state().workspaceTabs).toHaveLength(3);
      menu("close-other-tabs");
      expect(state().workspaceTabs.map((tab) => tab.id)).toEqual([tabId, active]);
      menu("toggle-changes");
      expect(state().workbenchOpen).toBe(false);
      menu("toggle-files");
      expect(state().activeWorkspaceTabId).toBe(tabId);
    } finally {
      dispose();
    }
  });

  it("does not act on a tab or window beneath the command palette or a confirmation", async () => {
    const { state, dispatch, dispose } = setup();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "alertdialog");
    try {
      await dispatch({ kind: "ui.setSpotlight", open: true });
      expect(requestClose()).toBe(false);
      menu("new-tab");
      expect(state().workspaceTabs).toHaveLength(0);
      await dispatch({ kind: "ui.setSpotlight", open: false });
      menu("new-tab");
      document.body.append(dialog);
      expect(requestClose()).toBe(false);
      menu("toggle-files");
      expect(state().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab"]);
    } finally {
      dialog.remove();
      dispose();
    }
  });
});
