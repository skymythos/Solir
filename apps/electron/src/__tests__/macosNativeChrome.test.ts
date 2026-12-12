import { describe, expect, it } from "vitest";
import {
  loadMacOSGlassAddon,
  MacOSGlassBackingController,
  parseGlassRegions,
  resolveChromeAddonCandidates,
  type GlassHostWindow,
  type MacOSGlassAddon,
} from "../main/macosNativeChrome";

interface FakeGlassWindow extends GlassHostWindow {
  destroyed: boolean;
  emitClosed(): void;
}

function createFakeWindow(): FakeGlassWindow {
  const listeners: Array<() => void> = [];
  const win: FakeGlassWindow = {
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

function createFakeAddon(): {
  readonly addon: MacOSGlassAddon;
  readonly regionCalls: Array<{ key: number; json: string }>;
  readonly appearances: Array<{ key: number; mode: string }>;
  readonly unmountedKeys: number[];
} {
  let nextKey = 10;
  const regionCalls: Array<{ key: number; json: string }> = [];
  const appearances: Array<{ key: number; mode: string }> = [];
  const unmountedKeys: number[] = [];

  const addon: MacOSGlassAddon = {
    mount() {
      const key = nextKey;
      nextKey += 1;
      return key;
    },
    setGlassRegions(key, json) {
      regionCalls.push({ key, json });
      return true;
    },
    setAppearance(key, mode) {
      appearances.push({ key, mode });
      return true;
    },
    unmount(key) {
      unmountedKeys.push(key);
      return true;
    },
    inspectLayout() {
      return JSON.stringify({ mounted: true, isOpaque: false, glassViewCount: 1 });
    },
    getWindowNumber() {
      return 42;
    },
  };

  return { addon, regionCalls, appearances, unmountedKeys };
}

describe("macOS Behind-DOM Liquid Glass Loader, Parser, and Controller", () => {
  it("returns null on non-darwin platforms and falls back gracefully when binary is absent", () => {
    expect(loadMacOSGlassAddon({ platform: "linux" })).toBeNull();
    expect(loadMacOSGlassAddon({ platform: "win32" })).toBeNull();
    expect(
      loadMacOSGlassAddon({
        platform: "darwin",
        baseDir: "/nonexistent/main",
        resourcesPath: "/nonexistent/resources",
        existsSync: () => false,
      })
    ).toBeNull();

    const candidates = resolveChromeAddonCandidates("/app/dist/main", "/app/Resources");
    expect(candidates[0]).toContain("solir_macos_chrome.node");

    const brokenLoaded = loadMacOSGlassAddon({
      platform: "darwin",
      baseDir: "/app/dist/main",
      existsSync: () => true,
      requireAddon: () => ({ invalid: true }),
    });
    expect(brokenLoaded).toBeNull();
  });

  it("parses glass regions at L0 and drops malformed entries", () => {
    expect(parseGlassRegions(null)).toEqual([]);
    expect(parseGlassRegions("bad")).toEqual([]);
    expect(
      parseGlassRegions([
        { id: "sidebar", x: 10.4, y: 10.2, width: 244.6, height: 860.1, cornerRadius: 20 },
        { id: "", x: 0, y: 0, width: 100, height: 100, cornerRadius: 12 },
        { id: "bad", x: Number.NaN, y: 0, width: 100, height: 100, cornerRadius: 12 },
      ])
    ).toEqual([{ id: "sidebar", x: 10, y: 10, width: 245, height: 860, cornerRadius: 20 }]);
  });

  it("buffers pending regions until mount, deduplicates updates, and cleans up on close", () => {
    const fake = createFakeAddon();
    const controller = new MacOSGlassBackingController<FakeGlassWindow>(fake.addon);
    expect(controller.isAvailable).toBe(true);

    const winA = createFakeWindow();
    const winB = createFakeWindow();
    const sidebarRect = [
      { id: "sidebar", x: 10, y: 10, width: 244, height: 860, cornerRadius: 20 },
    ];

    expect(controller.setGlassRegions(winA, sidebarRect)).toBe(false);
    expect(controller.setAppearance(winA, "light")).toBe(false);
    expect(controller.mountWindow(winA)).toBe(true);
    expect(controller.mountWindow(winB)).toBe(true);
    expect(controller.isMounted(winA)).toBe(true);
    expect(controller.isMounted(winB)).toBe(true);

    expect(controller.setGlassRegions(winA, sidebarRect)).toBe(true);
    expect(fake.regionCalls).toHaveLength(1);

    expect(controller.setGlassRegions(winA, [])).toBe(true);
    expect(fake.regionCalls).toHaveLength(2);

    expect(controller.setAppearance(winB, "dark")).toBe(true);
    expect(fake.appearances).toEqual([
      { key: 10, mode: "light" },
      { key: 11, mode: "dark" },
    ]);

    winA.emitClosed();
    expect(controller.isMounted(winA)).toBe(false);
    expect(fake.unmountedKeys).toEqual([10]);

    controller.disposeAll();
    expect(fake.unmountedKeys).toEqual([10, 11]);
  });
});
