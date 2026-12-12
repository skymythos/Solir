export interface NativeGlassRegionRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius: number;
}

interface ElectronGlassWindow {
  readonly solirHost?: unknown;
  readonly solirElectronBridge?: {
    readonly host?: unknown;
    readonly hasNativeGlass?: boolean;
    readonly glass?: {
      readonly setRegions?: (regions: readonly NativeGlassRegionRect[]) => void;
    };
  };
}

const activeRegions = new Map<string, NativeGlassRegionRect>();
let lastSerialized = "";

function resolveGlassSetter(): ((regions: readonly NativeGlassRegionRect[]) => void) | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as ElectronGlassWindow;
  if (win.solirHost !== "electron") return null;
  const bridge = win.solirElectronBridge;
  if (!bridge || bridge.host !== "electron" || bridge.hasNativeGlass !== true) return null;
  if (typeof bridge.glass?.setRegions !== "function") return null;
  return bridge.glass.setRegions;
}

function flushGlassRegions(): void {
  const setter = resolveGlassSetter();
  if (!setter) return;
  const list = Array.from(activeRegions.values());
  const nextJson = JSON.stringify(list);
  if (nextJson === lastSerialized) return;
  lastSerialized = nextJson;
  setter(list);
}

function measureGlassRegion(
  el: HTMLElement,
  id: string,
  cornerRadius: number
): NativeGlassRegionRect {
  const rect = el.getBoundingClientRect();
  return {
    id,
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.max(0, Math.round(rect.width)),
    height: Math.max(0, Math.round(rect.height)),
    cornerRadius: Math.max(0, Math.round(cornerRadius)),
  };
}

export function attachNativeGlassRegion(
  el: HTMLElement | null,
  id: string,
  cornerRadius: number
): (() => void) | undefined {
  if (!el) return undefined;
  const sync = () => {
    const measured = measureGlassRegion(el, id, cornerRadius);
    if (measured.width <= 0 || measured.height <= 0) {
      activeRegions.delete(id);
    } else {
      activeRegions.set(id, measured);
    }
    flushGlassRegions();
  };

  sync();
  let observer: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(sync);
    observer.observe(el);
  }
  window.addEventListener("resize", sync, { passive: true });
  return () => {
    observer?.disconnect();
    window.removeEventListener("resize", sync);
    activeRegions.delete(id);
    flushGlassRegions();
  };
}
