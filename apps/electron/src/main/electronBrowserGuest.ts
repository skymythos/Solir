import { session, WebContentsView, type BrowserWindow } from "electron";
import type { BrowserBounds } from "../shared/bridgeContract";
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

export function createElectronBrowserGuestFactory(
  getMainWindow: () => BrowserWindow | null
): BrowserGuestFactory {
  return {
    createGuest(partition: string, events: BrowserGuestEvents): BrowserGuestHandle {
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
      let attached = false;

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
        async destroy(clearStorage: boolean) {
          this.detach();
          if (!wc.isDestroyed()) {
            wc.close();
          }
          if (clearStorage) {
            await guestSession.clearStorageData();
          }
        },
      };
    },
  };
}
