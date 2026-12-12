import crypto from "node:crypto";
import { session, WebContentsView, type BrowserWindow, type Rectangle } from "electron";
import type {
  BrowserAnnotationPin,
  BrowserAnnotationRect,
  BrowserBounds,
} from "../shared/bridgeContract";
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
    const size = img.getSize();
    if (size.width > 320) {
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

function attachGuestNavigationListeners(
  wc: Electron.WebContents,
  events: BrowserGuestEvents
): void {
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (event, url) => {
    events.onWillNavigate(url, () => event.preventDefault());
  });
  wc.on("will-redirect", (event, url) => {
    events.onWillNavigate(url, () => event.preventDefault());
  });
  wc.on("did-navigate", (_event, url) => {
    events.onDidNavigate(
      url,
      wc.navigationHistory.canGoBack(),
      wc.navigationHistory.canGoForward()
    );
  });
  wc.on("did-navigate-in-page", (_event, url) => {
    events.onDidNavigate(
      url,
      wc.navigationHistory.canGoBack(),
      wc.navigationHistory.canGoForward()
    );
  });
  wc.on("did-start-loading", () => events.onLoadingChanged(true));
  wc.on("did-stop-loading", () => events.onLoadingChanged(false));
  wc.on("page-title-updated", (_event, title) => events.onTitleUpdated(title));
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
  let attached = false;
  let annotationEnabled = false;
  let annotationPins: readonly BrowserAnnotationPin[] = [];

  attachGuestNavigationListeners(wc, events);

  wc.on("console-message", (details) => {
    const picked = parseAnnotationConsoleMessage(details.message, annotationNonce);
    if (picked === null || !events.onAnnotationPicked) return;
    void captureAnnotationThumbnail(wc, view, picked.rect).then((thumbnailDataUrl) => {
      events.onAnnotationPicked?.({
        url: picked.url,
        selector: picked.selector,
        tagName: picked.tagName,
        textExcerpt: picked.textExcerpt,
        rect: picked.rect,
        thumbnailDataUrl,
      });
    });
  });

  wc.on("did-finish-load", () => {
    if (annotationEnabled) {
      void safeExecuteJs(wc, buildAnnotationOverlayScript(annotationNonce, true));
    }
    if (annotationPins.length > 0) {
      void safeExecuteJs(wc, buildSyncPinsScript(annotationPins));
    }
  });

  return {
    partition,
    loadURL(url: string) {
      void wc.loadURL(url);
    },
    goBack() {
      if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    },
    goForward() {
      if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    },
    reload() {
      wc.reload();
    },
    setBounds(bounds: BrowserBounds) {
      view.setBounds(bounds);
    },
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
      if (win !== null && !win.isDestroyed()) {
        win.contentView.removeChildView(view);
      }
      attached = false;
    },
    captureSnapshot() {
      return captureFullPageSnapshot(wc, attached);
    },
    async setAnnotationMode(enabled: boolean) {
      annotationEnabled = enabled;
      await safeExecuteJs(wc, buildAnnotationOverlayScript(annotationNonce, enabled));
    },
    async syncAnnotationPins(pins: readonly BrowserAnnotationPin[]) {
      annotationPins = pins;
      await safeExecuteJs(wc, buildSyncPinsScript(pins));
    },
    async destroy(clearStorage: boolean) {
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
