import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { GlassRegionRect } from "../shared/bridgeContract";
import { isRecord, parseGlassRegions } from "./macosNativeChromeParsers";

export { parseGlassRegions };

export interface MacOSGlassAddon {
  mount(nativeWindowHandle: Buffer): number;
  setGlassRegions(windowKey: number, regionsJson: string): boolean;
  setAppearance(windowKey: number, mode: string): boolean;
  unmount(windowKey: number): boolean;
  inspectLayout(windowKey: number): string;
  getWindowNumber(windowKey: number): number;
}

export interface GlassHostWindow {
  getNativeWindowHandle(): Buffer;
  isDestroyed(): boolean;
  once(event: "closed", listener: () => void): void;
}

export interface LoadMacOSGlassAddonOptions {
  readonly platform?: NodeJS.Platform;
  readonly baseDir?: string;
  readonly resourcesPath?: string;
  readonly existsSync?: (candidate: string) => boolean;
  readonly requireAddon?: (candidate: string) => unknown;
}

const REQUIRED_ADDON_METHODS = [
  "mount",
  "setGlassRegions",
  "setAppearance",
  "unmount",
  "inspectLayout",
  "getWindowNumber",
] as const;

function isValidMacOSGlassAddon(raw: unknown): raw is MacOSGlassAddon {
  if (!isRecord(raw)) return false;
  return REQUIRED_ADDON_METHODS.every((key) => typeof raw[key] === "function");
}

export function resolveChromeAddonCandidates(
  baseDir: string,
  resourcesPath?: string
): readonly string[] {
  const candidates: string[] = [];
  if (resourcesPath && resourcesPath.length > 0) {
    candidates.push(path.join(resourcesPath, "app", "dist", "native", "solir_macos_chrome.node"));
    candidates.push(path.join(resourcesPath, "native", "solir_macos_chrome.node"));
  }
  candidates.push(path.resolve(baseDir, "..", "native", "solir_macos_chrome.node"));
  candidates.push(path.resolve(baseDir, "..", "..", "dist", "native", "solir_macos_chrome.node"));
  candidates.push(
    path.resolve(process.cwd(), "apps", "electron", "dist", "native", "solir_macos_chrome.node")
  );
  return candidates;
}

function defaultRequireAddon(candidate: string): unknown {
  const localRequire = createRequire(candidate);
  return localRequire(candidate);
}

function tryLoadGlassCandidate(
  candidate: string,
  loadFn: (target: string) => unknown
): MacOSGlassAddon | null {
  try {
    const loaded = loadFn(candidate);
    if (isValidMacOSGlassAddon(loaded)) return loaded;
  } catch (err) {
    process.stderr.write(`solir-electron: macos glass addon load skipped: ${String(err)}\n`);
  }
  return null;
}

export function loadMacOSGlassAddon(
  options: LoadMacOSGlassAddonOptions = {}
): MacOSGlassAddon | null {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") return null;

  const baseDir = options.baseDir ?? __dirname;
  const checkExists = options.existsSync ?? fs.existsSync;
  const loadFn = options.requireAddon ?? defaultRequireAddon;
  const candidates = resolveChromeAddonCandidates(baseDir, options.resourcesPath);

  for (const candidate of candidates) {
    if (!checkExists(candidate)) continue;
    const loaded = tryLoadGlassCandidate(candidate, loadFn);
    if (loaded !== null) return loaded;
  }
  return null;
}

export class MacOSGlassBackingController<W extends GlassHostWindow = GlassHostWindow> {
  private readonly addon: MacOSGlassAddon | null;
  private readonly pendingRegions = new Map<W, string>();
  private readonly pendingAppearances = new Map<W, "system" | "light" | "dark">();
  private readonly lastPushedRegions = new Map<W, string>();
  private readonly mountedKeys = new Map<W, number>();

  constructor(addon: MacOSGlassAddon | null) {
    this.addon = addon;
  }

  get isAvailable(): boolean {
    return this.addon !== null;
  }

  isMounted(win: W | null): boolean {
    if (win === null) return false;
    return this.mountedKeys.has(win);
  }

  mountWindow(win: W): boolean {
    if (this.addon === null || win.isDestroyed()) return false;
    if (this.mountedKeys.has(win)) return true;

    const handleKey = this.addon.mount(win.getNativeWindowHandle());
    if (handleKey <= 0) return false;

    this.mountedKeys.set(win, handleKey);
    const pendingJson = this.pendingRegions.get(win);
    if (pendingJson !== undefined) {
      this.pendingRegions.delete(win);
      this.lastPushedRegions.set(win, pendingJson);
      this.addon.setGlassRegions(handleKey, pendingJson);
    }
    const pendingAppearance = this.pendingAppearances.get(win);
    if (pendingAppearance !== undefined) {
      this.pendingAppearances.delete(win);
      this.addon.setAppearance(handleKey, pendingAppearance);
    }

    win.once("closed", () => {
      this.unmountWindow(win);
    });
    return true;
  }

  setGlassRegions(win: W | null, regions: readonly GlassRegionRect[]): boolean {
    if (this.addon === null || win === null || win.isDestroyed()) return false;
    const json = JSON.stringify(regions);
    const key = this.mountedKeys.get(win);
    if (key === undefined) {
      this.pendingRegions.set(win, json);
      return false;
    }
    if (this.lastPushedRegions.get(win) === json) return true;
    this.lastPushedRegions.set(win, json);
    return this.addon.setGlassRegions(key, json);
  }

  setAppearance(win: W | null, mode: "system" | "light" | "dark"): boolean {
    if (this.addon === null || win === null || win.isDestroyed()) return false;
    const key = this.mountedKeys.get(win);
    if (key === undefined) {
      this.pendingAppearances.set(win, mode);
      return false;
    }
    return this.addon.setAppearance(key, mode);
  }

  inspectLayout(win: W | null): string {
    if (this.addon === null || win === null || win.isDestroyed()) return "{}";
    const key = this.mountedKeys.get(win);
    if (key === undefined) return "{}";
    return this.addon.inspectLayout(key);
  }

  unmountWindow(win: W | null): void {
    if (win === null) return;
    const key = this.mountedKeys.get(win);
    this.mountedKeys.delete(win);
    this.pendingRegions.delete(win);
    this.pendingAppearances.delete(win);
    this.lastPushedRegions.delete(win);
    if (this.addon !== null && key !== undefined) {
      this.addon.unmount(key);
    }
  }

  disposeAll(): void {
    const windows = Array.from(this.mountedKeys.keys());
    for (const win of windows) {
      this.unmountWindow(win);
    }
  }
}
