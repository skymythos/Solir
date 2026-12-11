import path from "node:path";
import {
  BrowserWindow,
  nativeTheme,
  systemPreferences,
  type BrowserWindowConstructorOptions,
} from "electron";
import { SOLIR_IPC_CHANNELS, type HostSurfaceEvent } from "../shared/bridgeContract";
import { SOLIR_APP_HOST, SOLIR_ENTRY_URL, SOLIR_SCHEME } from "./solirProtocolResolver";

export interface MainWindowConfig {
  readonly preloadPath: string;
  readonly useNativeChrome?: boolean;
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

function resolveNativeChromeBg(): string {
  if (nativeTheme.shouldUseDarkColors) return "#131314";
  return "#f7f3ec";
}

function buildWindowOptions(
  preloadPath: string,
  useNativeChrome: boolean
): BrowserWindowConstructorOptions {
  const webPreferences: Electron.WebPreferences = {
    preload: preloadPath,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
  if (process.platform === "darwin" && useNativeChrome) {
    return {
      width: 1380,
      height: 880,
      minWidth: 960,
      minHeight: 640,
      show: false,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 24, y: 21 },
      backgroundColor: resolveNativeChromeBg(),
      acceptFirstMouse: true,
      webPreferences,
    };
  }
  const base: BrowserWindowConstructorOptions = {
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    transparent: true,
    backgroundColor: "#00000000",
    acceptFirstMouse: true,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 16 },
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

export function createMainWindow(config: MainWindowConfig): {
  readonly window: BrowserWindow;
  readonly disposeThemeListeners: () => void;
} {
  const win = new BrowserWindow(
    buildWindowOptions(path.resolve(config.preloadPath), config.useNativeChrome === true)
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
    win.show();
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
