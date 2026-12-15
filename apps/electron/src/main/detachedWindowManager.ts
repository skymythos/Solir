import path from "node:path";
import { BrowserWindow, type BrowserWindowConstructorOptions } from "electron";
import type { DetachTabRequest } from "../shared/bridgeContract";
import { SOLIR_APP_HOST, SOLIR_ENTRY_URL, SOLIR_SCHEME } from "./solirProtocolResolver";
import { emitCurrentThemeAndAccent } from "./windowManager";

const MACOS_DETACHED_TRAFFIC_LIGHT_POSITION = { x: 16, y: 16 } as const;

export interface DetachedHostWindow {
  isDestroyed(): boolean;
  focus(): void;
  show(): void;
  close(): void;
  once(event: "closed", listener: () => void): void;
}

export interface DetachedWindowSpec {
  readonly tabId: string;
  readonly kind: string;
  readonly title: string;
  readonly url: string;
}

export type DetachedWindowFactory<TWin extends DetachedHostWindow> = (
  spec: DetachedWindowSpec
) => TWin;

export interface DetachedWindowManagerOptions<TWin extends DetachedHostWindow> {
  readonly createWindow: DetachedWindowFactory<TWin>;
  readonly onClosed?: (tabId: string) => void;
}

export interface ElectronDetachedWindowFactoryOptions {
  readonly preloadPath: string;
  readonly useNativeGlass?: boolean;
  readonly onBeforeShow?: (win: BrowserWindow) => void;
  readonly onDidFinishLoad?: (win: BrowserWindow) => void;
}

export function buildDetachedTabUrl(tabId: string, kind: string): string {
  const parsed = new URL(SOLIR_ENTRY_URL);
  parsed.searchParams.set("detachedTabId", tabId);
  parsed.searchParams.set("detachedKind", kind);
  return parsed.toString();
}

function isAllowedSolirUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === `${SOLIR_SCHEME}:` && parsed.hostname === SOLIR_APP_HOST;
  } catch {
    return false;
  }
}

export function buildDetachedWindowOptions(
  preloadPath: string,
  title: string,
  useNativeGlass: boolean,
  platform: NodeJS.Platform = process.platform
): BrowserWindowConstructorOptions {
  const webPreferences: Electron.WebPreferences = {
    preload: path.resolve(preloadPath),
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
  const base: BrowserWindowConstructorOptions = {
    width: 720,
    height: 540,
    minWidth: 420,
    minHeight: 320,
    show: false,
    alwaysOnTop: true,
    title,
    acceptFirstMouse: true,
    webPreferences,
  };
  if (platform !== "darwin") {
    return {
      ...base,
      frame: true,
      transparent: false,
    };
  }
  const darwinOptions: BrowserWindowConstructorOptions = {
    ...base,
    transparent: true,
    backgroundColor: "#00000000",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: MACOS_DETACHED_TRAFFIC_LIGHT_POSITION,
  };
  if (useNativeGlass) {
    return darwinOptions;
  }
  return {
    ...darwinOptions,
    vibrancy: "sidebar",
    visualEffectState: "active",
  };
}

export function createElectronDetachedWindowFactory(
  options: ElectronDetachedWindowFactoryOptions
): DetachedWindowFactory<BrowserWindow> {
  return (spec) => {
    const win = new BrowserWindow(
      buildDetachedWindowOptions(options.preloadPath, spec.title, options.useNativeGlass === true)
    );
    if (process.platform === "darwin") {
      win.setAlwaysOnTop(true, "floating");
    }
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, nextUrl) => {
      if (!isAllowedSolirUrl(nextUrl)) {
        event.preventDefault();
      }
    });
    win.webContents.on("did-finish-load", () => {
      emitCurrentThemeAndAccent(win);
      options.onDidFinishLoad?.(win);
    });
    win.once("ready-to-show", () => {
      options.onBeforeShow?.(win);
      win.show();
      win.focus();
    });
    void win.loadURL(spec.url);
    return win;
  };
}

function closeAllWindows<TWin extends DetachedHostWindow>(entries: readonly TWin[]): void {
  for (const win of entries) {
    if (!win.isDestroyed()) {
      win.close();
    }
  }
}

export class DetachedWindowManager<TWin extends DetachedHostWindow = DetachedHostWindow> {
  private readonly createWindow: DetachedWindowFactory<TWin>;
  private readonly onClosed?: (tabId: string) => void;
  private readonly windows = new Map<string, TWin>();
  private disposingAll = false;

  constructor(options: DetachedWindowManagerOptions<TWin>) {
    this.createWindow = options.createWindow;
    this.onClosed = options.onClosed;
  }

  get size(): number {
    return this.windows.size;
  }

  getAllWindows(): TWin[] {
    const live: TWin[] = [];
    for (const win of this.windows.values()) {
      if (!win.isDestroyed()) {
        live.push(win);
      }
    }
    return live;
  }

  hasTab(tabId: string): boolean {
    const existing = this.windows.get(tabId);
    if (!existing || existing.isDestroyed()) return false;
    return true;
  }

  listDetachedTabIds(): readonly string[] {
    return Array.from(this.windows.keys());
  }

  detachTab(request: DetachTabRequest): boolean {
    const tabId = request.tabId.trim();
    const kind = request.kind.trim();
    if (!tabId || !kind) return false;

    const existing = this.windows.get(tabId);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return true;
    }
    if (existing) {
      this.windows.delete(tabId);
    }

    const title = request.title.trim() || kind;
    const win = this.createWindow({
      tabId,
      kind,
      title,
      url: buildDetachedTabUrl(tabId, kind),
    });
    this.windows.set(tabId, win);
    win.once("closed", () => {
      this.handleWindowClosed(tabId, win);
    });
    return true;
  }

  restoreTab(rawTabId: string): boolean {
    const tabId = rawTabId.trim();
    if (!tabId) return false;
    const win = this.windows.get(tabId);
    if (!win) return false;
    this.windows.delete(tabId);
    if (!win.isDestroyed()) {
      win.close();
    }
    this.onClosed?.(tabId);
    return true;
  }

  disposeAll(): void {
    const entries = Array.from(this.windows.values());
    this.windows.clear();
    this.disposingAll = true;
    try {
      closeAllWindows(entries);
    } finally {
      this.disposingAll = false;
    }
  }

  private handleWindowClosed(tabId: string, win: TWin): void {
    if (this.windows.get(tabId) !== win) return;
    this.windows.delete(tabId);
    if (!this.disposingAll) {
      this.onClosed?.(tabId);
    }
  }
}
