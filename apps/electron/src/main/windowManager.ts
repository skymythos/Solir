import path from "node:path";
import {
  BrowserWindow,
  nativeTheme,
  screen,
  systemPreferences,
  type BrowserWindowConstructorOptions,
} from "electron";
import { SOLIR_IPC_CHANNELS, type HostSurfaceEvent } from "../shared/bridgeContract";
import { SOLIR_APP_HOST, SOLIR_ENTRY_URL, SOLIR_SCHEME } from "./solirProtocolResolver";
import {
  attachWindowBoundsPersistence,
  MIN_MAIN_WINDOW_HEIGHT,
  MIN_MAIN_WINDOW_WIDTH,
  parseWindowBoundsEnv,
  resolveInitialWindowBounds,
  type DisplayWorkArea,
  type WindowBoundsRect,
} from "./windowBoundsStore";
import { broadcastToWindows, collectLiveWindows } from "./windowBroadcast";
import type { MacOSGlassBackingController } from "./macosNativeChrome";

const MACOS_TRAFFIC_LIGHT_POSITION = { x: 24, y: 21 } as const;

export interface MainWindowConfig {
  readonly preloadPath: string;
  readonly userDataDir?: string;
  readonly useNativeGlass?: boolean;
  readonly onBeforeShow?: (win: BrowserWindow) => void;
  readonly onDidFinishLoad?: (win: BrowserWindow) => void;
  readonly getBroadcastWindows?: () => readonly BrowserWindow[];
}

export interface MainWindowOptionsInput {
  readonly preloadPath: string;
  readonly useNativeGlass: boolean;
  readonly initialBounds?: WindowBoundsRect | null;
  readonly platform?: NodeJS.Platform;
}

function isAllowedMainUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === `${SOLIR_SCHEME}:` && parsed.hostname === SOLIR_APP_HOST;
  } catch {
    return false;
  }
}

function resolveDefaultMainWindowSize(
  isDarwin: boolean,
  useNativeGlass: boolean
): { readonly width: number; readonly height: number } {
  if (isDarwin && useNativeGlass) {
    return { width: 1380, height: 880 };
  }
  return { width: 1280, height: 820 };
}

export function buildMainWindowOptions(
  input: MainWindowOptionsInput
): BrowserWindowConstructorOptions {
  const platform = input.platform ?? process.platform;
  const isDarwin = platform === "darwin";
  const webPreferences: Electron.WebPreferences = {
    preload: input.preloadPath,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
  };
  const geometry =
    input.initialBounds ?? resolveDefaultMainWindowSize(isDarwin, input.useNativeGlass);
  const common: BrowserWindowConstructorOptions = {
    ...geometry,
    minWidth: MIN_MAIN_WINDOW_WIDTH,
    minHeight: MIN_MAIN_WINDOW_HEIGHT,
    show: false,
    acceptFirstMouse: true,
    webPreferences,
  };
  if (!isDarwin) {
    return {
      ...common,
      frame: true,
      transparent: false,
    };
  }
  const darwinOptions: BrowserWindowConstructorOptions = {
    ...common,
    transparent: true,
    backgroundColor: "#00000000",
    titleBarStyle: "hiddenInset",
    trafficLightPosition: MACOS_TRAFFIC_LIGHT_POSITION,
  };
  if (input.useNativeGlass) {
    return darwinOptions;
  }
  return {
    ...darwinOptions,
    vibrancy: "sidebar",
    visualEffectState: "active",
  };
}

function readActiveDisplayWorkAreas(): DisplayWorkArea[] {
  try {
    return screen.getAllDisplays().map((display) => display.workArea);
  } catch {
    return [];
  }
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

function resolveBroadcastTargets(
  win: BrowserWindow,
  getBroadcastWindows?: () => readonly BrowserWindow[]
): readonly BrowserWindow[] {
  if (!getBroadcastWindows) return [win];
  const targets = getBroadcastWindows();
  if (targets.length === 0) return [win];
  return targets;
}

export function createMainWindow(config: MainWindowConfig): {
  readonly window: BrowserWindow;
  readonly disposeThemeListeners: () => void;
} {
  const envRaw = process.env.SOLIR_WINDOW_BOUNDS;
  const initialBounds = resolveInitialWindowBounds({
    envRaw,
    userDataDir: config.userDataDir,
    displays: readActiveDisplayWorkAreas(),
  });
  const win = new BrowserWindow(
    buildMainWindowOptions({
      preloadPath: path.resolve(config.preloadPath),
      useNativeGlass: config.useNativeGlass === true,
      initialBounds,
    })
  );

  let disposeBounds: (() => void) | null = null;
  if (config.userDataDir && parseWindowBoundsEnv(envRaw) === null) {
    disposeBounds = attachWindowBoundsPersistence(win, config.userDataDir);
  }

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
    const targets = resolveBroadcastTargets(win, config.getBroadcastWindows);
    broadcastToWindows(targets, SOLIR_IPC_CHANNELS.HOST_EVENT, {
      type: "theme",
      shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
      themeSource: nativeTheme.themeSource,
    });
  };

  const onAccentChanged = (): void => {
    const targets = resolveBroadcastTargets(win, config.getBroadcastWindows);
    broadcastToWindows(targets, SOLIR_IPC_CHANNELS.HOST_EVENT, {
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
    disposeBounds?.();
    disposeBounds = null;
    nativeTheme.off("updated", onThemeUpdated);
    if (process.platform === "darwin" || process.platform === "win32") {
      systemPreferences.off("accent-color-changed", onAccentChanged);
    }
  };

  return { window: win, disposeThemeListeners };
}

export interface MainWindowHostOptions {
  readonly preloadPath: string;
  readonly userDataDir: string;
  readonly macosGlass: MacOSGlassBackingController<BrowserWindow>;
  readonly getDetachedWindows: () => readonly BrowserWindow[];
  readonly onDidFinishLoad?: (win: BrowserWindow) => void;
}

export function createMainWindowHost(options: MainWindowHostOptions) {
  let mainWindow: BrowserWindow | null = null;
  let disposeTheme: (() => void) | null = null;
  const getMainWindow = (): BrowserWindow | null => mainWindow;
  const getBroadcastWindows = (): BrowserWindow[] =>
    collectLiveWindows(getMainWindow, options.getDetachedWindows);
  const disposeThemeListeners = (): void => {
    disposeTheme?.();
    disposeTheme = null;
  };
  const openWindow = (): void => {
    const created = createMainWindow({
      preloadPath: options.preloadPath,
      userDataDir: options.userDataDir,
      useNativeGlass: options.macosGlass.isAvailable,
      onBeforeShow: (win) => options.macosGlass.mountWindow(win),
      onDidFinishLoad: options.onDidFinishLoad,
      getBroadcastWindows,
    });
    mainWindow = created.window;
    disposeTheme = created.disposeThemeListeners;
    mainWindow.on("closed", () => {
      disposeThemeListeners();
      options.macosGlass.unmountWindow(mainWindow);
      mainWindow = null;
    });
  };
  return { getMainWindow, getBroadcastWindows, openWindow, disposeThemeListeners };
}
