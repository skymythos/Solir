import { describe, expect, it } from "vitest";
import type { DetailBounds } from "../shared/bridgeContract";
import {
  loadMacOSChromeAddon,
  MacOSNativeChromeController,
  parseNativeChromeEvent,
  resolveChromeAddonCandidates,
  type ChromeHostWindow,
  type MacOSChromeAddon,
} from "../main/macosNativeChrome";

interface FakeChromeWindow extends ChromeHostWindow {
  destroyed: boolean;
  emitClosed(): void;
}

function createFakeWindow(): FakeChromeWindow {
  const listeners: Array<() => void> = [];
  const win: FakeChromeWindow = {
    destroyed: false,
    getNativeWindowHandle() {
      return Buffer.alloc(8, 1);
    },
    isDestroyed() {
      return win.destroyed;
    },
    once(_event, listener) {
      listeners.push(listener);
    },
    emitClosed() {
      win.destroyed = true;
      for (const cb of listeners) cb();
    },
  };
  return win;
}

function createFakeAddon(initialBounds: DetailBounds): {
  readonly addon: MacOSChromeAddon;
  readonly projections: Array<{ key: number; json: string }>;
  readonly appearances: Array<{ key: number; mode: string }>;
  readonly unmountedKeys: number[];
  emitFromNative(key: number, rawJson: string): void;
} {
  let nextKey = 10;
  const callbacks = new Map<number, (rawJson: string) => void>();
  const projections: Array<{ key: number; json: string }> = [];
  const appearances: Array<{ key: number; mode: string }> = [];
  const unmountedKeys: number[] = [];

  const addon: MacOSChromeAddon = {
    mount(_handle, onIntent) {
      const key = nextKey;
      nextKey += 1;
      callbacks.set(key, onIntent);
      return key;
    },
    updateProjection(key, json) {
      projections.push({ key, json });
      return true;
    },
    unmount(key) {
      unmountedKeys.push(key);
      callbacks.delete(key);
      return true;
    },
    toggleSidebar() {
      return true;
    },
    toggleInspector() {
      return true;
    },
    setAppearance(key, mode) {
      appearances.push({ key, mode });
      return true;
    },
    inspectLayout() {
      return JSON.stringify({ detailClipTopLeft: initialBounds });
    },
    getWindowNumber() {
      return 42;
    },
  };

  return {
    addon,
    projections,
    appearances,
    unmountedKeys,
    emitFromNative(key, rawJson) {
      callbacks.get(key)?.(rawJson);
    },
  };
}

describe("macOS Native Chrome Loader, Parser, and Controller", () => {
  it("returns null on non-darwin platforms and falls back gracefully when binary is absent", () => {
    expect(loadMacOSChromeAddon({ platform: "linux" })).toBeNull();
    expect(loadMacOSChromeAddon({ platform: "win32" })).toBeNull();
    expect(
      loadMacOSChromeAddon({
        platform: "darwin",
        baseDir: "/nonexistent/main",
        resourcesPath: "/nonexistent/resources",
        existsSync: () => false,
      })
    ).toBeNull();

    const candidates = resolveChromeAddonCandidates("/app/dist/main", "/app/Resources");
    expect(candidates[0]).toContain("solir_macos_chrome.node");

    const brokenLoaded = loadMacOSChromeAddon({
      platform: "darwin",
      baseDir: "/app/dist/main",
      existsSync: () => true,
      requireAddon: () => ({ invalid: true }),
    });
    expect(brokenLoaded).toBeNull();
  });

  it("parses detail.boundsChanged and domain intents at the L0 boundary", () => {
    expect(parseNativeChromeEvent("not-json")).toBeNull();
    expect(parseNativeChromeEvent("{}")).toBeNull();
    expect(
      parseNativeChromeEvent(JSON.stringify({ kind: "detail.boundsChanged", x: 10 }))
    ).toBeNull();

    expect(
      parseNativeChromeEvent(
        JSON.stringify({
          kind: "detail.boundsChanged",
          x: 266.4,
          y: 52.2,
          width: 828.6,
          height: -12,
        })
      )
    ).toEqual({
      type: "detailBounds",
      bounds: { x: 266, y: 52, width: 829, height: 0 },
    });

    expect(
      parseNativeChromeEvent(JSON.stringify({ kind: "session.select", sessionId: "sess-1" }))
    ).toEqual({
      type: "intent",
      intent: { kind: "session.select", sessionId: "sess-1" },
    });
  });

  it("manages multi-window mount, projections, intents, detail bounds, and clean teardown", () => {
    const fake = createFakeAddon({ x: 266, y: 52, width: 1114, height: 828 });
    const receivedIntents: Array<{ win: FakeChromeWindow; intent: Record<string, unknown> }> = [];
    const receivedBounds: Array<{ win: FakeChromeWindow; bounds: DetailBounds }> = [];

    const controller = new MacOSNativeChromeController<FakeChromeWindow>({
      addon: fake.addon,
      onIntent(win, intent) {
        receivedIntents.push({ win, intent });
      },
      onDetailBounds(win, bounds) {
        receivedBounds.push({ win, bounds });
      },
    });

    expect(controller.isAvailable).toBe(true);

    const winA = createFakeWindow();
    const winB = createFakeWindow();
    expect(controller.updateProjection(winA, '{"activeTab":"employees"}')).toBe(false);
    expect(controller.mountWindow(winA)).toBe(true);
    expect(controller.mountWindow(winB)).toBe(true);
    expect(controller.isMounted(winA)).toBe(true);
    expect(controller.isMounted(winB)).toBe(true);
    expect(controller.getDetailBounds(winA)).toEqual({ x: 266, y: 52, width: 1114, height: 828 });

    expect(controller.updateProjection(winA, '{"activeTab":"chat"}')).toBe(true);
    expect(controller.setAppearance(winB, "dark")).toBe(true);
    expect(controller.toggleSidebar(winA)).toBe(true);
    expect(controller.toggleInspector(winA)).toBe(true);
    expect(fake.projections).toEqual([
      { key: 10, json: '{"activeTab":"employees"}' },
      { key: 10, json: '{"activeTab":"chat"}' },
    ]);
    expect(fake.appearances).toEqual([{ key: 11, mode: "dark" }]);

    fake.emitFromNative(10, JSON.stringify({ kind: "session.select", sessionId: "sess-9" }));
    fake.emitFromNative(
      11,
      JSON.stringify({ kind: "detail.boundsChanged", x: 0, y: 52, width: 1380, height: 828 })
    );

    expect(receivedIntents).toHaveLength(1);
    expect(receivedIntents[0]?.win).toBe(winA);
    expect(receivedIntents[0]?.intent).toEqual({ kind: "session.select", sessionId: "sess-9" });
    expect(controller.getDetailBounds(winB)).toEqual({ x: 0, y: 52, width: 1380, height: 828 });

    winA.emitClosed();
    expect(controller.isMounted(winA)).toBe(false);
    expect(fake.unmountedKeys).toEqual([10]);

    controller.disposeAll();
    expect(controller.isMounted(winB)).toBe(false);
    expect(fake.unmountedKeys).toEqual([10, 11]);
  });

  it("handles null addon gracefully across all controller methods", () => {
    const controller = new MacOSNativeChromeController<FakeChromeWindow>({
      addon: null,
      onIntent() {},
      onDetailBounds() {},
    });
    const win = createFakeWindow();
    expect(controller.isAvailable).toBe(false);
    expect(controller.mountWindow(win)).toBe(false);
    expect(controller.isMounted(win)).toBe(false);
    expect(controller.updateProjection(win, "{}")).toBe(false);
    expect(controller.setAppearance(win, "light")).toBe(false);
    expect(controller.toggleSidebar(win)).toBe(false);
    expect(controller.toggleInspector(win)).toBe(false);
    expect(controller.getDetailBounds(win)).toBeNull();
    controller.disposeAll();
  });
});
