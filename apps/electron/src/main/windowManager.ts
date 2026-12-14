import path from "node:path";
import {
  BrowserWindow,
  nativeTheme,
  systemPreferences,
  type BrowserWindowConstructorOptions,
} from "electron";
import { SOLIR_IPC_CHANNELS, type HostSurfaceEvent } from "../shared/bridgeContract";
import { SOLIR_APP_HOST, SOLIR_ENTRY_URL, SOLIR_SCHEME } from "./solirProtocolResolver";

const MACOS_TRAFFIC_LIGHT_POSITION = { x: 24, y: 21 } as const;

export interface MainWindowConfig {
  readonly preloadPath: string;
  readonly useNativeGlass?: boolean;
  readonly onBeforeShow?: (win: BrowserWindow) => void;
  readonly onDidFinishLoad?: (win: BrowserWindow) => void;
}

function isAllowedMainUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === `${SOLIR_SCHEME}:` && parsed.hostname === SOLIR_APP_HOST;
  } catch {
    return false;
  }
}

interface WindowBoundsOverride {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function parseWindowBoundsEnv(raw: string | undefined): WindowBoundsOverride | null {
  if (!raw) return null;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [x = 0, y = 0, width = 0, height = 0] = parts;
  if (width < 960 || height < 640) return null;
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function buildWindowOptions(
  preloadPath: string,
  useNativeGlass: boolean
): BrowserWindowConstructorOptions {
  const webPreferences: Electron.WebPreferences = {
    preload: preloadPath,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
  const override = parseWindowBoundsEnv(process.env.SOLIR_WINDOW_BOUNDS);
  const geometry = override ?? { width: 1380, height: 880 };
  if (process.platform === "darwin" && useNativeGlass) {
    return {
      ...geometry,
      minWidth: 960,
      minHeight: 640,
      show: false,
      transparent: true,
      backgroundColor: "#00000000",
      titleBarStyle: "hiddenInset",
      trafficLightPosition: MACOS_TRAFFIC_LIGHT_POSITION,
      acceptFirstMouse: true,
      webPreferences,
    };
  }
  const base: BrowserWindowConstructorOptions = {
    ...(override ?? { width: 1280, height: 820 }),
    minWidth: 960,
    minHeight: 640,
    show: false,
    transparent: true,
    backgroundColor: "#00000000",
    acceptFirstMouse: true,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: MACOS_TRAFFIC_LIGHT_POSITION,
    webPreferences,
  };
  if (process.platform === "darwin") {
    return {
      ...base,
      vibrancy: "sidebar",
      visualEffectState: "active",
    };
  }
  return base;
}

export function sendHostSurfaceEvent(win: BrowserWindow | null, event: HostSurfaceEvent): void {
  if (win === null || win.isDestroyed()) return;
  win.webContents.send(SOLIR_IPC_CHANNELS.HOST_EVENT, event);
}

export function readAccentColorHex(): string {
  if (process.platform === "darwin" || process.platform === "win32") {
    const raw = systemPreferences.getAccentColor();
    if (raw.length >= 6) {
      return `#${raw.slice(0, 6)}`;
    }
  }
  return "#007aff";
}

export function emitCurrentThemeAndAccent(win: BrowserWindow | null): void {
  sendHostSurfaceEvent(win, {
    type: "theme",
    shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
    themeSource: nativeTheme.themeSource,
  });
  sendHostSurfaceEvent(win, {
    type: "accentColor",
    accentColorHex: readAccentColorHex(),
  });
}

function showMainWindow(win: BrowserWindow): void {
  if (process.env.SOLIR_SHOW_INACTIVE === "1") {
    win.showInactive();
    return;
  }
  win.show();
}

export function createMainWindow(config: MainWindowConfig): {
  readonly window: BrowserWindow;
  readonly disposeThemeListeners: () => void;
} {
  const win = new BrowserWindow(
    buildWindowOptions(path.resolve(config.preloadPath), config.useNativeGlass === true)
  );

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event, nextUrl) => {
    if (!isAllowedMainUrl(nextUrl)) {
      event.preventDefault();
    }
  });
  win.webContents.on("did-finish-load", () => {
    config.onDidFinishLoad?.(win);
  });

  win.once("ready-to-show", () => {
    config.onBeforeShow?.(win);
    showMainWindow(win);
    emitCurrentThemeAndAccent(win);
  });

  const onThemeUpdated = (): void => {
    sendHostSurfaceEvent(win, {
      type: "theme",
      shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
      themeSource: nativeTheme.themeSource,
    });
  };

  const onAccentChanged = (): void => {
    sendHostSurfaceEvent(win, {
      type: "accentColor",
      accentColorHex: readAccentColorHex(),
    });
  };

  nativeTheme.on("updated", onThemeUpdated);
  if (process.platform === "darwin" || process.platform === "win32") {
    systemPreferences.on("accent-color-changed", onAccentChanged);
  }

  void win.loadURL(SOLIR_ENTRY_URL);

  const disposeThemeListeners = (): void => {
    nativeTheme.off("updated", onThemeUpdated);
    if (process.platform === "darwin" || process.platform === "win32") {
      systemPreferences.off("accent-color-changed", onAccentChanged);
    }
  };

  return { window: win, disposeThemeListeners };
}
