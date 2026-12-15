import crypto from "node:crypto";
import { session, WebContentsView, type BrowserWindow, type Rectangle } from "electron";
import type {
  BrowserAnnotationPin,
  BrowserAnnotationRect,
  BrowserBounds,
} from "../shared/bridgeContract";
import {
  buildHideAgentCursorOverlayScript,
  buildShowAgentCursorOverlayScript,
} from "./browserAgentOverlay";
import {
  buildAnnotationOverlayScript,
  buildSyncPinsScript,
  parseAnnotationConsoleMessage,
} from "./browserAnnotationOverlay";
import type {
  BrowserGuestEvents,
  BrowserGuestFactory,
  BrowserGuestHandle,
} from "./browserViewManager";

interface GuestOverlayState {
  annotationEnabled: boolean;
  annotationPins: readonly BrowserAnnotationPin[];
  agentOverlayStatus: string | null;
}

function hardenGuestSession(partition: string): Electron.Session {
  const guestSession = session.fromPartition(partition);
  guestSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
  guestSession.setPermissionCheckHandler(() => false);
  return guestSession;
}

function clampCaptureRect(
  rect: BrowserAnnotationRect,
  viewBounds: BrowserBounds
): Rectangle | null {
  if (viewBounds.width <= 0 || viewBounds.height <= 0) return null;
  const pad = 8;
  const x = Math.max(0, Math.min(viewBounds.width - 1, Math.floor(rect.x - pad)));
  const y = Math.max(0, Math.min(viewBounds.height - 1, Math.floor(rect.y - pad)));
  const right = Math.min(viewBounds.width, Math.ceil(rect.x + rect.width + pad));
  const bottom = Math.min(viewBounds.height, Math.ceil(rect.y + rect.height + pad));
  const width = Math.max(24, Math.min(viewBounds.width - x, right - x));
  const height = Math.max(24, Math.min(viewBounds.height - y, bottom - y));
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

async function captureAnnotationThumbnail(
  wc: Electron.WebContents,
  view: WebContentsView,
  rect: BrowserAnnotationRect
): Promise<string | undefined> {
  if (wc.isDestroyed()) return undefined;
  const captureRect = clampCaptureRect(rect, view.getBounds());
  if (captureRect === null) return undefined;
  try {
    const img = await wc.capturePage(captureRect);
    if (img.isEmpty()) return undefined;
    if (img.getSize().width > 320) {
      return img.resize({ width: 320, quality: "good" }).toDataURL();
    }
    return img.toDataURL();
  } catch {
    return undefined;
  }
}

async function captureFullPageSnapshot(
  wc: Electron.WebContents,
  attached: boolean
): Promise<string | null> {
  if (wc.isDestroyed() || !attached) return null;
  try {
    const img = await wc.capturePage();
    if (img.isEmpty()) return null;
    return img.toDataURL();
  } catch {
    return null;
  }
}

async function safeExecuteJs(wc: Electron.WebContents, script: string): Promise<void> {
  if (wc.isDestroyed()) return;
  try {
    await wc.executeJavaScript(script, true);
  } catch {
    return;
  }
}

function readNavigationHistoryFlags(wc: Electron.WebContents): {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
} {
  if (wc.isDestroyed()) return { canGoBack: false, canGoForward: false };
  return {
    canGoBack: wc.navigationHistory.canGoBack(),
    canGoForward: wc.navigationHistory.canGoForward(),
  };
}

function attachGuestNavigationListeners(
  wc: Electron.WebContents,
  events: BrowserGuestEvents
): void {
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (event, url) => events.onWillNavigate(url, () => event.preventDefault()));
  wc.on("will-redirect", (event, url) => events.onWillNavigate(url, () => event.preventDefault()));
  const emitNav = (url: string): void => {
    const nav = readNavigationHistoryFlags(wc);
    events.onDidNavigate(url, nav.canGoBack, nav.canGoForward);
  };
  wc.on("did-navigate", (_event, url) => emitNav(url));
  wc.on("did-navigate-in-page", (_event, url) => emitNav(url));
  const emitLoad = (isLoading: boolean): void => {
    const nav = readNavigationHistoryFlags(wc);
    events.onLoadingChanged(isLoading, nav.canGoBack, nav.canGoForward);
  };
  wc.on("did-start-loading", () => emitLoad(true));
  wc.on("did-stop-loading", () => emitLoad(false));
  wc.on("page-title-updated", (_event, title) => events.onTitleUpdated(title));
}

function attachGuestOverlayListeners(args: {
  readonly wc: Electron.WebContents;
  readonly view: WebContentsView;
  readonly events: BrowserGuestEvents;
  readonly annotationNonce: string;
  readonly state: GuestOverlayState;
}): void {
  const { wc, view, events, annotationNonce, state } = args;
  wc.on("console-message", (details) => {
    const picked = parseAnnotationConsoleMessage(details.message, annotationNonce);
    if (picked === null || !events.onAnnotationPicked) return;
    void captureAnnotationThumbnail(wc, view, picked.rect).then((thumbnailDataUrl) => {
      events.onAnnotationPicked?.({ ...picked, thumbnailDataUrl });
    });
  });
  wc.on("did-finish-load", () => {
    if (state.annotationEnabled) {
      void safeExecuteJs(wc, buildAnnotationOverlayScript(annotationNonce, true));
    }
    if (state.annotationPins.length > 0) {
      void safeExecuteJs(wc, buildSyncPinsScript(state.annotationPins));
    }
    if (state.agentOverlayStatus !== null) {
      void safeExecuteJs(wc, buildShowAgentCursorOverlayScript(state.agentOverlayStatus));
    }
  });
}

function toggleWebContentsDevTools(wc: Electron.WebContents): void {
  if (wc.isDestroyed()) return;
  if (wc.isDevToolsOpened()) {
    wc.closeDevTools();
    return;
  }
  wc.openDevTools({ mode: "detach" });
}

function createElectronBrowserGuest(
  getMainWindow: () => BrowserWindow | null,
  partition: string,
  events: BrowserGuestEvents
): BrowserGuestHandle {
  const guestSession = hardenGuestSession(partition);
  const view = new WebContentsView({
    webPreferences: {
      session: guestSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const wc = view.webContents;
  const annotationNonce = `__SOLIR_ANN_${crypto.randomBytes(16).toString("hex")}__`;
  const overlayState: GuestOverlayState = {
    annotationEnabled: false,
    annotationPins: [],
    agentOverlayStatus: null,
  };
  let attached = false;

  attachGuestNavigationListeners(wc, events);
  attachGuestOverlayListeners({ wc, view, events, annotationNonce, state: overlayState });

  return {
    partition,
    loadURL: (url) => void wc.loadURL(url),
    goBack: () => {
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    },
    goForward: () => {
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    },
    reload: () => wc.reload(),
    canGoBack: () => readNavigationHistoryFlags(wc).canGoBack,
    canGoForward: () => readNavigationHistoryFlags(wc).canGoForward,
    setBounds: (bounds) => view.setBounds(bounds),
    attach() {
      if (attached) return;
      const win = getMainWindow();
      if (win === null || win.isDestroyed()) return;
      win.contentView.addChildView(view);
      attached = true;
    },
    detach() {
      if (!attached) return;
      const win = getMainWindow();
      if (win !== null && !win.isDestroyed()) win.contentView.removeChildView(view);
      attached = false;
    },
    captureSnapshot: () => captureFullPageSnapshot(wc, attached),
    async setAnnotationMode(enabled) {
      overlayState.annotationEnabled = enabled;
      await safeExecuteJs(wc, buildAnnotationOverlayScript(annotationNonce, enabled));
    },
    async syncAnnotationPins(pins) {
      overlayState.annotationPins = pins;
      await safeExecuteJs(wc, buildSyncPinsScript(pins));
    },
    toggleDevTools: () => toggleWebContentsDevTools(wc),
    closeDevTools() {
      if (!wc.isDestroyed() && wc.isDevToolsOpened()) wc.closeDevTools();
    },
    async showAgentCursorOverlay(statusText) {
      overlayState.agentOverlayStatus = statusText;
      await safeExecuteJs(wc, buildShowAgentCursorOverlayScript(statusText));
    },
    async hideAgentCursorOverlay() {
      overlayState.agentOverlayStatus = null;
      await safeExecuteJs(wc, buildHideAgentCursorOverlayScript());
    },
    async destroy(clearStorage) {
      this.detach();
      if (!wc.isDestroyed()) wc.close();
      if (clearStorage) await guestSession.clearStorageData();
    },
  };
}

export function createElectronBrowserGuestFactory(
  getMainWindow: () => BrowserWindow | null
): BrowserGuestFactory {
  return {
    createGuest(partition: string, events: BrowserGuestEvents): BrowserGuestHandle {
      return createElectronBrowserGuest(getMainWindow, partition, events);
    },
  };
}
