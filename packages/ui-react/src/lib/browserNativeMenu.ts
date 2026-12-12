export interface NativeMenuEntry {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly type?: "normal" | "separator";
}

interface ElectronHostEventsBridge {
  readonly showContextMenu?: (items: readonly NativeMenuEntry[]) => Promise<string | null>;
}

interface WindowWithHostEvents {
  readonly solirHost?: unknown;
  readonly solirElectronBridge?: {
    readonly hostEvents?: ElectronHostEventsBridge;
  };
}

function resolveShowContextMenu():
  | ((items: readonly NativeMenuEntry[]) => Promise<string | null>)
  | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as WindowWithHostEvents;
  if (win.solirHost !== "electron") return null;
  const fn = win.solirElectronBridge?.hostEvents?.showContextMenu;
  if (typeof fn !== "function") return null;
  return fn;
}

export function hasElectronNativeContextMenu(): boolean {
  return resolveShowContextMenu() !== null;
}

export async function showElectronNativeContextMenu(
  items: readonly NativeMenuEntry[]
): Promise<string | null> {
  const fn = resolveShowContextMenu();
  if (!fn) return null;
  try {
    return await fn(items);
  } catch {
    return null;
  }
}
