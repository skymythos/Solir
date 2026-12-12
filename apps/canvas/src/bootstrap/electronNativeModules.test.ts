import { afterEach, describe, expect, it } from "vitest";
import { createObjectGraph } from "@solir/stave";
import { attachElectronHostSurface } from "./electronHostSurface";
import {
  createElectronNativeModules,
  isElectronNativeHost,
  type ElectronBridgeSurface,
  type ElectronGlassRegion,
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
  delete document.documentElement.dataset.solirNativeGlass;
  delete document.documentElement.dataset.solirSystemTheme;
  document.documentElement.style.removeProperty("--solir-accent-color");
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
    expect(document.documentElement.dataset.solirNativeGlass).toBeUndefined();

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

  it("enables single-DOM behind-DOM macOS native glass without hijacking React component slots", () => {
    const pushedRegions: Array<readonly ElectronGlassRegion[]> = [];

    const bridge: ElectronBridgeSurface = {
      host: "electron",
      platform: "macos",
      hasNativeGlass: true,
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
      glass: {
        setRegions(regions) {
          pushedRegions.push(regions);
        },
      },
    };

    const win = window as unknown as MutableElectronWindow;
    win.solirHost = "electron";
    win.solirElectronBridge = bridge;

    const registry = createHostComponentRegistry();
    expect(registry.registeredIds.size).toBe(0);
    expect(registry.has("solir.sidebar")).toBe(false);
    expect(registry.has("solir.toolbar")).toBe(false);
    expect(registry.has("solir.composer")).toBe(false);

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
      ptyBridge: bridge.pty,
      browserBridge: bridge.browser,
    });

    const detachSurface = attachElectronHostSurface(graph);
    const detachBridge = attachNativeComponentBridge(graph, registry);

    expect(document.documentElement.dataset.solirNativeGlass).toBe("macos");
    expect(document.documentElement.dataset.solirNativeChrome).toBeUndefined();
    expect(document.documentElement.dataset.solirImmersive).toBe("macos");

    bridge.glass?.setRegions([
      { id: "sidebar", x: 10, y: 10, width: 244, height: 860, cornerRadius: 20 },
    ]);
    expect(pushedRegions).toHaveLength(1);

    detachBridge();
    detachSurface();
    graph.dispose();
  });
});
