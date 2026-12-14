import { ipcMain, type BrowserWindow } from "electron";
import {
  SOLIR_IPC_CHANNELS,
  type DetachTabRequest,
  type TrayStatusSnapshot,
} from "../shared/bridgeContract";
import { captureAppshot, parseAppshotRequest } from "./appshotsService";
import {
  createElectronDetachedWindowFactory,
  DetachedWindowManager,
} from "./detachedWindowManager";
import {
  applyEngineeringDictionary,
  OfflineDictationService,
  parseDictationDictionary,
} from "./offlineDictation";
import { LiveDictationController } from "./liveDictationSession";
import {
  createElectronMiniOverlayWindow,
  MiniOverlayCoordinator,
  registerMiniOverlayShortcut,
  SolirTrayController,
} from "./overlayAndTray";
import { sendHostSurfaceEvent } from "./windowManager";

export interface DesktopDelightRuntimeDeps {
  readonly preloadPath: string;
  readonly useNativeGlass: boolean;
  readonly onBeforeShowWindow?: (win: BrowserWindow) => void;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly openMainWindow: () => void;
  readonly quitApp: () => void;
  readonly solirHome?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export interface DesktopDelightRuntime {
  readonly detachedWindows: DetachedWindowManager<BrowserWindow>;
  readonly miniOverlay: MiniOverlayCoordinator<BrowserWindow>;
  readonly tray: SolirTrayController;
  readonly dictation: OfflineDictationService;
  registerIpcHandlers(): void;
  mountGlobalControls(): void;
  disposeAll(): void;
}

function noop(): void {}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function parseNonEmptyField(raw: Record<string, unknown>, key: string): string {
  const val = raw[key];
  if (typeof val !== "string" || !val.trim()) {
    throw new Error(`Expected non-empty string "${key}"`);
  }
  return val.trim();
}

function parseDetachTabPayload(raw: unknown): DetachTabRequest {
  if (!isRecord(raw)) throw new Error("Invalid detach tab payload");
  const tabId = parseNonEmptyField(raw, "tabId");
  const kind = parseNonEmptyField(raw, "kind");
  let title = kind;
  if (typeof raw.title === "string" && raw.title.trim().length > 0) {
    title = raw.title.trim();
  }
  return { tabId, kind, title };
}

function parseRestoreTabId(raw: unknown): string {
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  if (isRecord(raw)) return parseNonEmptyField(raw, "tabId");
  throw new Error("Invalid restore tab payload");
}

function parseOverlayPrompt(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (isRecord(raw) && typeof raw.prompt === "string") return raw.prompt;
  return "";
}

function parseNonNegativeCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  const floored = Math.floor(raw);
  if (floored <= 0) return 0;
  return floored;
}

function parseTrayStatusPayload(raw: unknown): TrayStatusSnapshot {
  if (!isRecord(raw)) return { activeRuns: 0, pendingApprovals: 0 };
  return {
    activeRuns: parseNonNegativeCount(raw.activeRuns),
    pendingApprovals: parseNonNegativeCount(raw.pendingApprovals),
  };
}

function parseTranscribeInput(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (isRecord(raw) && typeof raw.input === "string") return raw.input;
  throw new Error("Invalid local dictation input");
}

function parseOptionalLocale(raw: unknown): string | undefined {
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  if (isRecord(raw) && typeof raw.locale === "string" && raw.locale.trim().length > 0) {
    return raw.locale.trim();
  }
  return undefined;
}

function focusOrOpenMainWindow(
  getMainWindow: () => BrowserWindow | null,
  openMainWindow: () => void
): BrowserWindow | null {
  let win = getMainWindow();
  if (win === null || win.isDestroyed()) {
    openMainWindow();
    win = getMainWindow();
  }
  if (win !== null && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  return win;
}

function registerDesktopDelightIpcHandlers(args: {
  readonly detachedWindows: DetachedWindowManager<BrowserWindow>;
  readonly miniOverlay: MiniOverlayCoordinator<BrowserWindow>;
  readonly tray: SolirTrayController;
  readonly dictation: OfflineDictationService;
  readonly liveDictation: LiveDictationController;
}): void {
  const { detachedWindows, miniOverlay, tray, dictation, liveDictation } = args;
  ipcMain.handle(SOLIR_IPC_CHANNELS.DETACH_TAB, (_event, raw) =>
    detachedWindows.detachTab(parseDetachTabPayload(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.RESTORE_TAB, (_event, raw) =>
    detachedWindows.restoreTab(parseRestoreTabId(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.OVERLAY_TOGGLE, () => miniOverlay.toggle());
  ipcMain.handle(SOLIR_IPC_CHANNELS.OVERLAY_SUBMIT_PROMPT, (_event, raw) => {
    miniOverlay.submitPrompt(parseOverlayPrompt(raw));
  });
  ipcMain.on(SOLIR_IPC_CHANNELS.TRAY_UPDATE_STATUS, (_event, raw) => {
    tray.updateStatus(parseTrayStatusPayload(raw));
  });
  ipcMain.handle(SOLIR_IPC_CHANNELS.APPSHOT_CAPTURE, (_event, raw) =>
    captureAppshot(parseAppshotRequest(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.DICTATION_GET_STATUS, () => dictation.getStatus());
  ipcMain.handle(SOLIR_IPC_CHANNELS.DICTATION_SET_DICTIONARY, (_event, raw) =>
    dictation.setDictionary(parseDictationDictionary(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.DICTATION_TRANSCRIBE_LOCAL, (_event, raw) =>
    dictation.transcribeLocal(parseTranscribeInput(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.DICTATION_START_LIVE, (_event, raw) =>
    liveDictation.start(parseOptionalLocale(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.DICTATION_STOP_LIVE, () => {
    liveDictation.stop();
  });
}

export function createDesktopDelightRuntime(
  deps: DesktopDelightRuntimeDeps
): DesktopDelightRuntime {
  const detachedWindows = new DetachedWindowManager<BrowserWindow>({
    createWindow: createElectronDetachedWindowFactory({
      preloadPath: deps.preloadPath,
      useNativeGlass: deps.useNativeGlass,
      onBeforeShow: deps.onBeforeShowWindow,
    }),
    onClosed(tabId) {
      sendHostSurfaceEvent(deps.getMainWindow(), { type: "detachedTabClosed", tabId });
    },
  });

  const miniOverlay = new MiniOverlayCoordinator<BrowserWindow>({
    createWindow: (url) => createElectronMiniOverlayWindow(deps.preloadPath, url),
    onFocusMainWindow() {
      focusOrOpenMainWindow(deps.getMainWindow, deps.openMainWindow);
    },
    onPromptSubmit(prompt) {
      sendHostSurfaceEvent(deps.getMainWindow(), { type: "overlayPromptSubmit", prompt });
    },
  });

  const tray = new SolirTrayController({
    onOpenSolir() {
      focusOrOpenMainWindow(deps.getMainWindow, deps.openMainWindow);
    },
    onToggleOverlay() {
      miniOverlay.toggle();
    },
    onOpenApprovals() {
      const win = focusOrOpenMainWindow(deps.getMainWindow, deps.openMainWindow);
      sendHostSurfaceEvent(win, { type: "menuAction", action: "open-approvals" });
    },
    onQuit: deps.quitApp,
    env: deps.env,
  });

  const dictation = new OfflineDictationService({ solirHome: deps.solirHome, env: deps.env });
  const liveDictation = new LiveDictationController({
    getDictionary: () => dictation.getDictionary(),
    applyDictionary: (raw, entries) => applyEngineeringDictionary(raw, entries).text,
    emitEvent(ev) {
      const win = deps.getMainWindow();
      if (win && !win.isDestroyed()) {
        win.webContents.send(SOLIR_IPC_CHANNELS.DICTATION_LIVE_EVENT, ev);
      }
    },
    env: deps.env,
  });
  let unregisterShortcut: () => void = noop;

  return {
    detachedWindows,
    miniOverlay,
    tray,
    dictation,
    registerIpcHandlers() {
      registerDesktopDelightIpcHandlers({
        detachedWindows,
        miniOverlay,
        tray,
        dictation,
        liveDictation,
      });
    },
    mountGlobalControls() {
      unregisterShortcut = registerMiniOverlayShortcut(miniOverlay, deps.env);
      tray.mount();
    },
    disposeAll() {
      liveDictation.stop();
      unregisterShortcut();
      unregisterShortcut = noop;
      tray.dispose();
      miniOverlay.dispose();
      detachedWindows.disposeAll();
    },
  };
}
