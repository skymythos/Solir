import { afterEach, describe, expect, it } from "vite-plus/test";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { Capabilities, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { SolirWorkspace } from "../components/shell/SolirWorkspace";
import { StaveProvider } from "../primitives/StaveContext";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

function createTestNative(): NativeModules {
  return {
    cache: {
      get: async () => null,
      put: async () => {},
      evict: async () => {},
    },
    storage: {
      getString: () => null,
      setString: () => {},
      remove: () => {},
    },
    hostUI: {
      copyToClipboard: async () => {},
      setColorScheme: () => {},
      notify: () => {},
    },
    link: {
      send: async () => {},
      onFrame: () => () => {},
    },
    secureStorage: {
      setSecret: async () => {},
      deleteSecret: async () => {},
      hasKey: async () => false,
    },
    trust: {
      publicKey: async () => "00".repeat(32),
      authorize: async () => ({
        grantScope: "deny",
        signatureHex: "",
        publicKeyHex: "",
        actor: "test",
      }),
    },
    desktop: {},
  };
}

function createDesktopCapabilities(): Capabilities {
  return {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: true,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
}

describe("desktop titlebar drag and zoom regions", () => {
  it("marks sidebar titlebar, main topbar, workbench tab strip, and docked summary header as deep drag regions", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1600 });
    const graph = createObjectGraph({
      windowId: "main",
      native: createTestNative(),
      capabilities: createDesktopCapabilities(),
    });

    try {
      render(
        <StaveProvider graph={graph}>
          <SolirWorkspace />
        </StaveProvider>
      );

      const sidebar = screen.getByTestId("solir-floating-sidebar");
      const sidebarDrag = sidebar.querySelector('[data-tauri-drag-region="deep"]');
      expect(sidebarDrag).not.toBeNull();
      expect(sidebarDrag?.textContent).toContain("Solir");

      await act(async () => {
        await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "settings" });
      });
      const mainHeader = document.querySelector('main > header[data-tauri-drag-region="deep"]');
      expect(mainHeader).not.toBeNull();

      await act(async () => {
        await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "chat" });
        await graph.dispatcher.dispatch({ kind: "workspaceTab.new" });
        await graph.dispatcher.dispatch({ kind: "ui.toggleSummary", open: true });
      });

      const splitStrip = screen.getByTestId("solir-workspace-tab-strip");
      expect(splitStrip.getAttribute("data-tauri-drag-region")).toBe("deep");
      expect(splitStrip.classList.contains("solir-macos-topbar-safe")).toBe(false);
      const tablist = splitStrip.querySelector('[role="tablist"]');
      expect(tablist?.getAttribute("data-tauri-drag-region")).toBe("false");

      const summary = screen.getByTestId("solir-summary");
      expect(summary.querySelector('[data-tauri-drag-region="deep"]')).not.toBeNull();

      await act(async () => {
        await graph.dispatcher.dispatch({ kind: "workspace.cycleLayoutMode" });
        await graph.dispatcher.dispatch({ kind: "ui.toggleSidebar" });
      });

      const fullStrip = screen.getByTestId("solir-workspace-tab-strip");
      expect(fullStrip.getAttribute("data-tauri-drag-region")).toBe("deep");
      expect(fullStrip.getAttribute("data-sidebar-open")).toBe("false");
      expect(fullStrip.classList.contains("solir-macos-topbar-safe")).toBe(true);
    } finally {
      graph.dispose();
    }
  });
});
