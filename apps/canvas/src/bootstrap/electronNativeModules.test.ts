import { afterEach, describe, expect, it, vi } from "vitest";
import { createObjectGraph } from "@solir/stave";
import { attachElectronHostSurface } from "./electronHostSurface";
import {
  createElectronNativeModules,
  isElectronNativeHost,
  type ElectronBridgeSurface,
  type ElectronDetailBounds,
} from "./electronNativeModules";
import { attachNativeComponentBridge, createHostComponentRegistry } from "./nativeComponentBridge";
import { createWebViewDomHelpers } from "./webviewDomHelpers";

interface MutableElectronWindow {
  solirHost?: string;
  solirElectronBridge?: ElectronBridgeSurface;
  solirRegisteredComponents?: string[];
}

function resetElectronWindow() {
  const win = window as unknown as MutableElectronWindow;
  delete win.solirHost;
  delete win.solirElectronBridge;
  delete win.solirRegisteredComponents;
  delete document.documentElement.dataset.solirHost;
  delete document.documentElement.dataset.solirPlatform;
  delete document.documentElement.dataset.solirImmersive;
  delete document.documentElement.dataset.solirNativeChrome;
  delete document.documentElement.dataset.solirSystemTheme;
  document.documentElement.style.removeProperty("--solir-accent-color");
  document.documentElement.style.removeProperty("--solir-detail-x");
  document.documentElement.style.removeProperty("--solir-detail-y");
  document.documentElement.style.removeProperty("--solir-detail-w");
  document.documentElement.style.removeProperty("--solir-detail-h");
}

afterEach(() => {
  resetElectronWindow();
});

describe("Electron Canvas Bootstrap & Host Surface", () => {
  it("detects Electron host, delivers batched link frames, and wires host surface events", async () => {
    expect(isElectronNativeHost()).toBe(false);

    const invoked: string[] = [];
    const batchListeners = new Set<(frames: ArrayBuffer[]) => void>();
    const hostEventListeners = new Set<(ev: Record<string, unknown>) => void>();

    const bridge: ElectronBridgeSurface = {
      host: "electron",
      platform: "macos",
      link: {
        async send() {},
        onFrame() {
          return () => {};
        },
        onFrameBatch(cb) {
          batchListeners.add(cb);
          return () => {
            batchListeners.delete(cb);
          };
        },
      },
      native: {
        async invoke(method) {
          invoked.push(method);
          if (method === "trust.publicKey") return { publicKeyHex: "aa".repeat(32) };
          if (method === "secureStorage.hasKey") return { exists: true };
          return { ok: true };
        },
      },
      pty: {
        async send() {},
        onChunk() {
          return () => {};
        },
        onChunkBatch() {
          return () => {};
        },
      },
      browser: {
        async invoke() {
          return { ok: true };
        },
        onEvent() {
          return () => {};
        },
      },
      hostEvents: {
        onEvent(cb) {
          hostEventListeners.add(cb);
          return () => {
            hostEventListeners.delete(cb);
          };
        },
        async showContextMenu() {
          return null;
        },
      },
    };

    const win = window as unknown as MutableElectronWindow;
    win.solirHost = "electron";
    win.solirElectronBridge = bridge;

    expect(isElectronNativeHost()).toBe(true);
    const native = createElectronNativeModules(createWebViewDomHelpers());
    expect(native).not.toBeNull();
    if (!native) return;

    const receivedLengths: number[] = [];
    const unsub = native.link.onFrame((buf) => receivedLengths.push(buf.byteLength));
    for (const cb of batchListeners) cb([new ArrayBuffer(4), new ArrayBuffer(9)]);
    expect(receivedLengths).toEqual([4, 9]);
    unsub();

    expect(await native.trust.publicKey()).toBe("aa".repeat(32));
    expect(await native.secureStorage.hasKey("openai")).toBe(true);
    expect(invoked).toContain("trust.publicKey");
    expect(invoked).toContain("secureStorage.hasKey");

    const graph = createObjectGraph({
      native,
      capabilities: {
        supportsNativeLiquidGlass: true,
        supportsLocalPty: true,
        supportsFilePicker: true,
        supportsP2PDirect: true,
        supportsSystemKeychain: true,
        prefersReducedTransparency: false,
        prefersReducedMotion: false,
        viewportClass: "wide",
      },
      ptyBridge: bridge.pty,
      browserBridge: bridge.browser,
    });

    const detach = attachElectronHostSurface(graph);
    expect(document.documentElement.dataset.solirHost).toBe("electron");
    expect(document.documentElement.dataset.solirPlatform).toBe("macos");
    expect(document.documentElement.dataset.solirImmersive).toBe("macos");

    const emitHostEvent = (ev: Record<string, unknown>) => {
      for (const cb of hostEventListeners) cb(ev);
    };

    emitHostEvent({ type: "accentColor", accentColorHex: "#3b82f6" });
    expect(document.documentElement.style.getPropertyValue("--solir-accent-color")).toBe("#3b82f6");

    emitHostEvent({ type: "theme", shouldUseDarkColors: true, themeSource: "system" });
    expect(document.documentElement.dataset.solirSystemTheme).toBe("dark");

    emitHostEvent({ type: "menuAction", action: "toggle-browser" });
    expect(graph.getState().workbenchTab).toBe("browser");

    emitHostEvent({ type: "menuAction", action: "open-settings" });
    expect(graph.getState().settingsDialogOpen).toBe(true);

    detach();
    graph.dispose();
  });

  it("activates native chrome registration, 16ms coalesced projections, intents, and detailBounds CSS vars", async () => {
    vi.useFakeTimers();
    const pushedProjections: string[] = [];
    const intentListeners = new Set<(intent: Record<string, unknown>) => void>();
    const boundsListeners = new Set<(bounds: ElectronDetailBounds) => void>();

    const bridge: ElectronBridgeSurface = {
      host: "electron",
      platform: "macos",
      hasNativeChrome: true,
      link: {
        async send() {},
        onFrame() {
          return () => {};
        },
        onFrameBatch() {
          return () => {};
        },
      },
      native: {
        async invoke() {
          return { ok: true };
        },
      },
      pty: {
        async send() {},
        onChunk() {
          return () => {};
        },
        onChunkBatch() {
          return () => {};
        },
      },
      browser: {
        async invoke() {
          return { ok: true };
        },
        onEvent() {
          return () => {};
        },
      },
      hostEvents: {
        onEvent() {
          return () => {};
        },
        async showContextMenu() {
          return null;
        },
      },
      component: {
        async updateProjection(json) {
          pushedProjections.push(json);
        },
        onIntent(cb) {
          intentListeners.add(cb);
          return () => {
            intentListeners.delete(cb);
          };
        },
        onDetailBounds(cb) {
          boundsListeners.add(cb);
          cb({ x: 266, y: 52, width: 1114, height: 828 });
          return () => {
            boundsListeners.delete(cb);
          };
        },
      },
    };

    const win = window as unknown as MutableElectronWindow;
    win.solirHost = "electron";
    win.solirElectronBridge = bridge;

    const registry = createHostComponentRegistry();
    expect(win.solirRegisteredComponents).toEqual([
      "solir.sidebar",
      "solir.toolbar",
      "solir.composer",
    ]);
    expect(registry.has("solir.sidebar")).toBe(true);
    expect(registry.has("solir.toolbar")).toBe(true);
    expect(registry.has("solir.composer")).toBe(true);

    const native = createElectronNativeModules(createWebViewDomHelpers());
    expect(native).not.toBeNull();
    if (!native) return;

    const graph = createObjectGraph({
      native,
      capabilities: {
        supportsNativeLiquidGlass: true,
        supportsLocalPty: true,
        supportsFilePicker: true,
        supportsP2PDirect: true,
        supportsSystemKeychain: true,
        prefersReducedTransparency: false,
        prefersReducedMotion: false,
        viewportClass: "wide",
      },
    });

    const detachBridge = attachNativeComponentBridge(graph, registry);
    const detachSurface = attachElectronHostSurface(graph);

    expect(document.documentElement.dataset.solirNativeChrome).toBe("macos");
    expect(document.documentElement.style.getPropertyValue("--solir-detail-x")).toBe("266px");
    expect(document.documentElement.style.getPropertyValue("--solir-detail-y")).toBe("52px");
    expect(document.documentElement.style.getPropertyValue("--solir-detail-w")).toBe("1114px");
    expect(document.documentElement.style.getPropertyValue("--solir-detail-h")).toBe("828px");
    expect(pushedProjections).toHaveLength(1);

    for (const cb of intentListeners) {
      cb({ kind: "nav.setTab", tab: "automation" });
      cb({ kind: "ade.setMode", mode: "chat" });
    }
    expect(graph.getState().activeTab).toBe("automation");
    expect(graph.getState().adeMode).toBe("chat");
    expect(pushedProjections).toHaveLength(1);

    vi.advanceTimersByTime(16);
    expect(pushedProjections).toHaveLength(2);
    const latest = JSON.parse(pushedProjections[1] ?? "{}") as {
      activeTab?: string;
      adeMode?: string;
    };
    expect(latest.activeTab).toBe("automation");
    expect(latest.adeMode).toBe("chat");

    for (const cb of boundsListeners) {
      cb({ x: 0, y: 52, width: 1380, height: 828 });
    }
    expect(document.documentElement.style.getPropertyValue("--solir-detail-x")).toBe("0px");
    expect(document.documentElement.style.getPropertyValue("--solir-detail-w")).toBe("1380px");

    detachSurface();
    detachBridge();
    graph.dispose();
    vi.useRealTimers();
  });
});
