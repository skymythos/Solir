import { app, type BrowserWindow } from "electron";
import {
  CONNECTOR_DEEP_LINK_SCHEME,
  createConnectorDeepLinkDispatcher,
  createPendingDeepLinkChannel,
  findConnectorDeepLinkInArgv,
} from "./connectorDeepLink";
import type { MacOSGlassBackingController } from "./macosNativeChrome";
import { createMainWindowHost, sendHostSurfaceEvent } from "./windowManager";

export function mountEarlyDeepLinkListener() {
  const channel = createPendingDeepLinkChannel();
  app.on("open-url", (event, url) => {
    event.preventDefault();
    channel.enqueueOrDispatch(url);
  });
  return channel;
}

export function attachSecondInstanceDeepLinks(
  channel: ReturnType<typeof createPendingDeepLinkChannel>,
  getMainWindow: () => BrowserWindow | null
): void {
  app.on("second-instance", (_ev, argv) => {
    const deepLink = findConnectorDeepLinkInArgv(argv);
    if (deepLink !== null) channel.enqueueOrDispatch(deepLink);
    const win = getMainWindow();
    if (win === null || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
}

export function registerDeepLinkClient(): void {
  try {
    app.setAsDefaultProtocolClient(CONNECTOR_DEEP_LINK_SCHEME);
  } catch {}
}

export function setupMainHostAndDeepLinks(
  preloadPath: string,
  userDataDir: string,
  macosGlass: MacOSGlassBackingController<BrowserWindow>,
  getDetachedWindows: () => readonly BrowserWindow[]
) {
  let host: ReturnType<typeof createMainWindowHost> | null = null;
  const deepLinks = createConnectorDeepLinkDispatcher<BrowserWindow>({
    getMainWindow: () => host?.getMainWindow() ?? null,
    openWindow: () => host?.openWindow(),
    isWindowLoaded: (win) => !win.isDestroyed() && !win.webContents.isLoadingMainFrame(),
    focusWindow: (win) => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.focus();
    },
    sendEvent: (win, event) => sendHostSurfaceEvent(win, event),
  });
  host = createMainWindowHost({
    preloadPath,
    userDataDir,
    macosGlass,
    getDetachedWindows,
    onDidFinishLoad: (win) => deepLinks.flushLoadedWindow(win),
  });
  return { host, deepLinks };
}
