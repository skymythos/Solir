import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DetailBounds } from "../shared/bridgeContract";

export interface MacOSChromeAddon {
  mount(nativeWindowHandle: Buffer, onIntent: (rawJson: string) => void): number;
  updateProjection(windowKey: number, json: string): boolean;
  unmount(windowKey: number): boolean;
  toggleSidebar(windowKey: number): boolean;
  toggleInspector(windowKey: number): boolean;
  setAppearance(windowKey: number, mode: string): boolean;
  inspectLayout(windowKey: number): string;
  getWindowNumber(windowKey: number): number;
}

export interface ChromeHostWindow {
  getNativeWindowHandle(): Buffer;
  isDestroyed(): boolean;
  once(event: "closed", listener: () => void): void;
}

export type ParsedChromeEvent =
  | { readonly type: "detailBounds"; readonly bounds: DetailBounds }
  | { readonly type: "intent"; readonly intent: Record<string, unknown> };

export interface LoadMacOSChromeAddonOptions {
  readonly platform?: NodeJS.Platform;
  readonly baseDir?: string;
  readonly resourcesPath?: string;
  readonly existsSync?: (candidate: string) => boolean;
  readonly requireAddon?: (candidate: string) => unknown;
}

export interface MacOSNativeChromeDeps<W extends ChromeHostWindow = ChromeHostWindow> {
  readonly addon: MacOSChromeAddon | null;
  readonly onIntent: (win: W, intent: Record<string, unknown>) => void;
  readonly onDetailBounds: (win: W, bounds: DetailBounds) => void;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function withSafeInsets(base: DetailBounds, top: unknown, bottom: unknown): DetailBounds {
  let result = base;
  if (isFiniteNumber(top)) result = { ...result, topInset: Math.max(0, Math.round(top)) };
  if (isFiniteNumber(bottom)) result = { ...result, bottomInset: Math.max(0, Math.round(bottom)) };
  return result;
}

function parseDetailBoundsRecord(raw: Record<string, unknown>): DetailBounds | null {
  if (
    !isFiniteNumber(raw.x) ||
    !isFiniteNumber(raw.y) ||
    !isFiniteNumber(raw.width) ||
    !isFiniteNumber(raw.height)
  ) {
    return null;
  }
  const base: DetailBounds = {
    x: Math.round(raw.x),
    y: Math.round(raw.y),
    width: Math.max(0, Math.round(raw.width)),
    height: Math.max(0, Math.round(raw.height)),
  };
  return withSafeInsets(base, raw.topInset, raw.bottomInset);
}

export function parseNativeChromeEvent(rawJson: string): ParsedChromeEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.kind !== "string" || parsed.kind.length === 0) {
    return null;
  }
  if (parsed.kind === "detail.boundsChanged") {
    const bounds = parseDetailBoundsRecord(parsed);
    if (bounds === null) return null;
    return { type: "detailBounds", bounds };
  }
  return { type: "intent", intent: parsed };
}

function parseLayoutDetailBounds(layoutJson: string): DetailBounds | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(layoutJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.detailClipTopLeft)) return null;
  const base = parseDetailBoundsRecord(parsed.detailClipTopLeft);
  if (base === null) return null;
  if (!isRecord(parsed.detailSafeAreaInsets)) return base;
  return withSafeInsets(base, parsed.detailSafeAreaInsets.top, parsed.detailSafeAreaInsets.bottom);
}

function isValidMacOSChromeAddon(raw: unknown): raw is MacOSChromeAddon {
  if (!isRecord(raw)) return false;
  const required = [
    "mount",
    "updateProjection",
    "unmount",
    "toggleSidebar",
    "toggleInspector",
    "setAppearance",
    "inspectLayout",
    "getWindowNumber",
  ];
  for (const key of required) {
    if (typeof raw[key] !== "function") return false;
  }
  return true;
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

function tryLoadChromeCandidate(
  candidate: string,
  loadFn: (target: string) => unknown
): MacOSChromeAddon | null {
  try {
    const loaded = loadFn(candidate);
    if (isValidMacOSChromeAddon(loaded)) return loaded;
  } catch (err) {
    process.stderr.write(`solir-electron: macos chrome addon load skipped: ${String(err)}\n`);
  }
  return null;
}

export function loadMacOSChromeAddon(
  options: LoadMacOSChromeAddonOptions = {}
): MacOSChromeAddon | null {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") return null;

  const baseDir = options.baseDir ?? __dirname;
  const checkExists = options.existsSync ?? fs.existsSync;
  const loadFn = options.requireAddon ?? defaultRequireAddon;
  const candidates = resolveChromeAddonCandidates(baseDir, options.resourcesPath);

  for (const candidate of candidates) {
    if (!checkExists(candidate)) continue;
    const loaded = tryLoadChromeCandidate(candidate, loadFn);
    if (loaded !== null) return loaded;
  }
  return null;
}

export class MacOSNativeChromeController<W extends ChromeHostWindow = ChromeHostWindow> {
  private readonly addon: MacOSChromeAddon | null;
  private readonly onIntent: (win: W, intent: Record<string, unknown>) => void;
  private readonly onDetailBounds: (win: W, bounds: DetailBounds) => void;
  private readonly pendingProjections = new Map<W, string>();
  private readonly mountedKeys = new Map<W, number>();
  private readonly detailBoundsByWindow = new Map<W, DetailBounds>();

  constructor(deps: MacOSNativeChromeDeps<W>) {
    this.addon = deps.addon;
    this.onIntent = deps.onIntent;
    this.onDetailBounds = deps.onDetailBounds;
  }

  get isAvailable(): boolean {
    return this.addon !== null;
  }

  isMounted(win: W | null): boolean {
    if (win === null) return false;
    return this.mountedKeys.has(win);
  }

  getDetailBounds(win: W | null): DetailBounds | null {
    if (win === null) return null;
    return this.detailBoundsByWindow.get(win) ?? null;
  }

  mountWindow(win: W): boolean {
    if (this.addon === null || win.isDestroyed()) return false;
    if (this.mountedKeys.has(win)) return true;

    const handleKey = this.addon.mount(win.getNativeWindowHandle(), (rawJson) => {
      this.handleAddonMessage(win, rawJson);
    });
    if (handleKey <= 0) return false;

    this.mountedKeys.set(win, handleKey);
    const pendingJson = this.pendingProjections.get(win);
    if (pendingJson !== undefined) {
      this.pendingProjections.delete(win);
      this.addon.updateProjection(handleKey, pendingJson);
    }
    const initialBounds = parseLayoutDetailBounds(this.addon.inspectLayout(handleKey));
    if (initialBounds !== null) {
      this.detailBoundsByWindow.set(win, initialBounds);
      this.onDetailBounds(win, initialBounds);
    }

    win.once("closed", () => {
      this.unmountWindow(win);
    });
    return true;
  }

  updateProjection(win: W | null, json: string): boolean {
    if (this.addon === null || win === null || win.isDestroyed()) return false;
    const key = this.mountedKeys.get(win);
    if (key === undefined) {
      this.pendingProjections.set(win, json);
      return false;
    }
    return this.addon.updateProjection(key, json);
  }

  setAppearance(win: W | null, mode: "system" | "light" | "dark"): boolean {
    if (this.addon === null || win === null || win.isDestroyed()) return false;
    const key = this.mountedKeys.get(win);
    if (key === undefined) return false;
    return this.addon.setAppearance(key, mode);
  }

  toggleSidebar(win: W | null): boolean {
    if (this.addon === null || win === null || win.isDestroyed()) return false;
    const key = this.mountedKeys.get(win);
    if (key === undefined) return false;
    return this.addon.toggleSidebar(key);
  }

  toggleInspector(win: W | null): boolean {
    if (this.addon === null || win === null || win.isDestroyed()) return false;
    const key = this.mountedKeys.get(win);
    if (key === undefined) return false;
    return this.addon.toggleInspector(key);
  }

  unmountWindow(win: W | null): void {
    if (win === null) return;
    const key = this.mountedKeys.get(win);
    this.mountedKeys.delete(win);
    this.detailBoundsByWindow.delete(win);
    this.pendingProjections.delete(win);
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

  private handleAddonMessage(win: W, rawJson: string): void {
    if (win.isDestroyed()) return;
    const event = parseNativeChromeEvent(rawJson);
    if (event === null) return;
    if (event.type === "detailBounds") {
      this.detailBoundsByWindow.set(win, event.bounds);
      this.onDetailBounds(win, event.bounds);
      return;
    }
    this.onIntent(win, event.intent);
  }
}
