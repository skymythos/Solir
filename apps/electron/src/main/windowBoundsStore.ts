import fs from "node:fs";
import path from "node:path";

export const WINDOW_BOUNDS_FILENAME = "window-bounds.json";
export const MIN_MAIN_WINDOW_WIDTH = 960;
export const MIN_MAIN_WINDOW_HEIGHT = 640;

export interface WindowBoundsRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface DisplayWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PersistableWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isMaximized(): boolean;
  getBounds(): WindowBoundsRect;
  on(event: "move" | "resize" | "closed", listener: () => void): void;
  off(event: "move" | "resize" | "closed", listener: () => void): void;
}

export interface ResolveInitialBoundsOptions {
  readonly envRaw?: string;
  readonly userDataDir?: string;
  readonly displays: readonly DisplayWorkArea[];
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isFiniteNumber(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isFinite(raw);
}

export function parseWindowBoundsEnv(raw: string | undefined): WindowBoundsRect | null {
  if (!raw) return null;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [x = 0, y = 0, width = 0, height = 0] = parts;
  if (width < MIN_MAIN_WINDOW_WIDTH || height < MIN_MAIN_WINDOW_HEIGHT) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function loadPersistedWindowBounds(userDataDir: string): WindowBoundsRect | null {
  const filePath = path.join(userDataDir, WINDOW_BOUNDS_FILENAME);
  if (!fs.existsSync(filePath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { x, y, width, height } = parsed;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(MIN_MAIN_WINDOW_WIDTH, Math.round(width)),
    height: Math.max(MIN_MAIN_WINDOW_HEIGHT, Math.round(height)),
  };
}

export function savePersistedWindowBounds(userDataDir: string, bounds: WindowBoundsRect): void {
  const normalized: WindowBoundsRect = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(MIN_MAIN_WINDOW_WIDTH, Math.round(bounds.width)),
    height: Math.max(MIN_MAIN_WINDOW_HEIGHT, Math.round(bounds.height)),
  };
  const filePath = path.join(userDataDir, WINDOW_BOUNDS_FILENAME);
  const tmpPath = `${filePath}.tmp`;
  try {
    fs.mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(tmpPath, JSON.stringify(normalized), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } catch {
    return;
  }
}

function intersectionArea(a: WindowBoundsRect, b: DisplayWorkArea): number {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  const overlapW = right - left;
  const overlapH = bottom - top;
  if (overlapW <= 0 || overlapH <= 0) return 0;
  return overlapW * overlapH;
}

function clampDimension(desired: number, minSize: number, displayMax: number): number {
  if (displayMax <= 0) return Math.max(minSize, Math.round(desired));
  if (displayMax < minSize) return Math.round(displayMax);
  return Math.max(minSize, Math.min(Math.round(desired), Math.round(displayMax)));
}

function selectTargetDisplay(
  bounds: WindowBoundsRect,
  displays: readonly DisplayWorkArea[]
): { readonly display: DisplayWorkArea; readonly overlap: number } | null {
  const first = displays[0];
  if (!first) return null;
  let best = first;
  let bestOverlap = intersectionArea(bounds, first);
  for (let i = 1; i < displays.length; i += 1) {
    const candidate = displays[i];
    if (!candidate) continue;
    const area = intersectionArea(bounds, candidate);
    if (area > bestOverlap) {
      best = candidate;
      bestOverlap = area;
    }
  }
  return { display: best, overlap: bestOverlap };
}

export function clampBoundsToVisibleDisplays(
  bounds: WindowBoundsRect,
  displays: readonly DisplayWorkArea[]
): WindowBoundsRect {
  const selected = selectTargetDisplay(bounds, displays);
  if (selected === null) {
    return {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(MIN_MAIN_WINDOW_WIDTH, Math.round(bounds.width)),
      height: Math.max(MIN_MAIN_WINDOW_HEIGHT, Math.round(bounds.height)),
    };
  }
  const { display, overlap } = selected;
  const width = clampDimension(bounds.width, MIN_MAIN_WINDOW_WIDTH, display.width);
  const height = clampDimension(bounds.height, MIN_MAIN_WINDOW_HEIGHT, display.height);
  if (overlap <= 0) {
    return {
      x: Math.round(display.x + Math.max(0, (display.width - width) / 2)),
      y: Math.round(display.y + Math.max(0, (display.height - height) / 2)),
      width,
      height,
    };
  }
  const maxX = Math.max(display.x, display.x + display.width - width);
  const maxY = Math.max(display.y, display.y + display.height - height);
  return {
    x: Math.round(Math.max(display.x, Math.min(bounds.x, maxX))),
    y: Math.round(Math.max(display.y, Math.min(bounds.y, maxY))),
    width,
    height,
  };
}

export function resolveInitialWindowBounds(
  options: ResolveInitialBoundsOptions
): WindowBoundsRect | null {
  const envOverride = parseWindowBoundsEnv(options.envRaw);
  if (envOverride !== null) {
    return envOverride;
  }
  if (!options.userDataDir) {
    return null;
  }
  const persisted = loadPersistedWindowBounds(options.userDataDir);
  if (persisted === null) {
    return null;
  }
  return clampBoundsToVisibleDisplays(persisted, options.displays);
}

export function attachWindowBoundsPersistence(
  win: PersistableWindow,
  userDataDir: string,
  debounceMs = 250
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const clearPending = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const flush = (): void => {
    timer = null;
    if (disposed || win.isDestroyed() || win.isMinimized() || win.isMaximized()) {
      return;
    }
    savePersistedWindowBounds(userDataDir, win.getBounds());
  };

  const scheduleSave = (): void => {
    if (disposed || win.isDestroyed()) return;
    clearPending();
    timer = setTimeout(flush, debounceMs);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearPending();
    win.off("move", scheduleSave);
    win.off("resize", scheduleSave);
    win.off("closed", dispose);
  };

  win.on("move", scheduleSave);
  win.on("resize", scheduleSave);
  win.on("closed", dispose);
  return dispose;
}
