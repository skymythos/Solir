import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { SOLIR_IPC_CHANNELS, type HostMenuAction } from "../shared/bridgeContract";
import { parseBrowserRequest } from "./browserIpcParser";
import { MAX_LIVE_BROWSER_VIEWS } from "./browserPolicy";
import { BrowserViewManager } from "./browserViewManager";
import { createElectronBrowserCookieService } from "./chromeCookieImporter";
import { ComputerUseHostManager } from "./computerUseHost";
import {
  createElectronApprovalAuthAdapter,
  createElectronSafeStorageCipher,
} from "./electronAuthAdapters";
import { createElectronBrowserGuestFactory } from "./electronBrowserGuest";
import {
  parseBinaryPayload,
  parseContextMenuItems,
  parseNativeInvokeEnvelope,
  parsePtySendEnvelope,
} from "./ipcParsers";
import {
  loadMacOSGlassAddon,
  MacOSGlassBackingController,
  parseGlassRegions,
} from "./macosNativeChrome";
import { installApplicationMenu, popupContextMenu } from "./nativeMenu";
import { NativeModulesHost } from "./nativeModulesHost";
import {
  confirmQuitWithActiveWork,
  createBeforeQuitHandler,
  parseActiveWorkPayload,
  QuitGuardState,
} from "./quitGuard";
import { SecretCustodyVault } from "./secretCustody";
import { SolirdSidecar } from "./solirdSidecar";
import { mountSolirProtocolHandler, registerSolirPrivilegedScheme } from "./solirProtocol";
import { ElectronTrustSigner } from "./trustSigner";
import { UdsBinaryBridge } from "./udsBridge";
import { createMainWindow, sendHostSurfaceEvent } from "./windowManager";

registerSolirPrivilegedScheme();

interface ShellRuntime {
  readonly sidecar: SolirdSidecar;
  readonly udsBridge: UdsBinaryBridge;
  readonly computerUse: ComputerUseHostManager;
  readonly nativeModules: NativeModulesHost;
  readonly browserManager: BrowserViewManager;
  readonly macosGlass: MacOSGlassBackingController<BrowserWindow>;
  readonly quitGuard: QuitGuardState;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly openWindow: () => void;
  readonly disposeThemeListeners: () => void;
}

function resolveCanvasDistDir(): string {
  const candidates = [
    path.join(process.resourcesPath, "app", "canvas-dist"),
    path.join(process.resourcesPath, "canvas-dist"),
    path.resolve(__dirname, "..", "..", "canvas-dist"),
    path.resolve(__dirname, "..", "..", "..", "canvas", "dist"),
    path.resolve(process.cwd(), "apps", "canvas", "dist"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "index.html"))) return candidate;
  }
  return path.resolve(__dirname, "..", "..", "..", "canvas", "dist");
}

function resolveWindowForEvent(
  sender: Electron.WebContents,
  fallback: () => BrowserWindow | null
): BrowserWindow | null {
  return BrowserWindow.fromWebContents(sender) ?? fallback();
}

function registerIpcHandlers(runtime: ShellRuntime): void {
  ipcMain.handle(SOLIR_IPC_CHANNELS.NATIVE_INVOKE, async (_event, rawEnvelope) =>
    runtime.nativeModules.dispatch(parseNativeInvokeEnvelope(rawEnvelope))
  );
  ipcMain.on(SOLIR_IPC_CHANNELS.LINK_SEND, (_event, rawFrame) => {
    runtime.udsBridge.sendFrame(parseBinaryPayload(rawFrame));
  });
  ipcMain.on(SOLIR_IPC_CHANNELS.PTY_SEND, (_event, rawPayload) => {
    const parsed = parsePtySendEnvelope(rawPayload);
    runtime.udsBridge.sendPtyChunk(parsed.sessionId, parsed.bytes);
  });
  ipcMain.handle(SOLIR_IPC_CHANNELS.BROWSER_INVOKE, async (_event, rawRequest) =>
    runtime.browserManager.handleRequest(parseBrowserRequest(rawRequest))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.CONTEXT_MENU, async (_event, rawItems) =>
    popupContextMenu(runtime.getMainWindow(), parseContextMenuItems(rawItems))
  );
  ipcMain.on(SOLIR_IPC_CHANNELS.GLASS_HAS_NATIVE, (event) => {
    event.returnValue = runtime.macosGlass.isAvailable;
  });
  ipcMain.on(SOLIR_IPC_CHANNELS.GLASS_SET_REGIONS, (event, rawRegions: unknown) => {
    const win = resolveWindowForEvent(event.sender, runtime.getMainWindow);
    runtime.macosGlass.setGlassRegions(win, parseGlassRegions(rawRegions));
  });
  ipcMain.on(SOLIR_IPC_CHANNELS.QUIT_GUARD_SET_ACTIVE_WORK, (_event, rawPayload: unknown) => {
    runtime.quitGuard.setActiveWork(parseActiveWorkPayload(rawPayload));
  });
}

function dispatchMenuAction(runtime: ShellRuntime, action: HostMenuAction): void {
  sendHostSurfaceEvent(runtime.getMainWindow(), { type: "menuAction", action });
}

function attachAppLifecycle(runtime: ShellRuntime): void {
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) runtime.openWindow();
  });

  app.on(
    "before-quit",
    createBeforeQuitHandler({
      quitGuard: runtime.quitGuard,
      confirmQuit: (counts) => confirmQuitWithActiveWork(runtime.getMainWindow(), counts),
      teardown: async () => {
        runtime.disposeThemeListeners();
        runtime.macosGlass.disposeAll();
        await runtime.browserManager.disposeAll();
        runtime.computerUse.stop();
        runtime.udsBridge.close();
        await runtime.sidecar.stop();
      },
      quitApp: () => {
        app.quit();
      },
    })
  );

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

function createUdsBridge(getMainWindow: () => BrowserWindow | null): UdsBinaryBridge {
  return new UdsBinaryBridge({
    onBatch(batch) {
      const win = getMainWindow();
      if (win === null || win.isDestroyed()) return;
      if (batch.linkFrames.length > 0) {
        win.webContents.send(SOLIR_IPC_CHANNELS.LINK_BATCH, batch.linkFrames);
      }
      if (batch.ptyChunks.length > 0) {
        win.webContents.send(SOLIR_IPC_CHANNELS.PTY_BATCH, batch.ptyChunks);
      }
    },
  });
}

async function startSidecarAndBridge(
  sidecar: SolirdSidecar,
  udsBridge: UdsBinaryBridge,
  trustSigner: ElectronTrustSigner,
  secretVault: SecretCustodyVault
): Promise<void> {
  try {
    const banner = await sidecar.start({
      devicePubKey: trustSigner.publicKeyHex,
      hostName: "Electron",
      initialSecrets: secretVault.exportAllForSidecar(),
      resourcesPath: process.resourcesPath,
      repoRoot: path.resolve(__dirname, "..", "..", "..", ".."),
      onPersistSecrets: (setMap, deleteKeys) => {
        secretVault.persistFromDaemon(setMap, deleteKeys);
      },
    });
    await udsBridge.connect(banner.socket, sidecar.bootSecret);
  } catch (err) {
    process.stderr.write(`solir-electron: sidecar bootstrap warning: ${String(err)}\n`);
  }
}

async function bootstrapElectronApp(): Promise<void> {
  await app.whenReady();
  mountSolirProtocolHandler(resolveCanvasDistDir());

  const userDataDir = app.getPath("userData");
  const vaultDir = path.join(userDataDir, "vault");
  const cipher = createElectronSafeStorageCipher();
  const secretVault = new SecretCustodyVault(vaultDir, cipher);

  let mainWindow: BrowserWindow | null = null;
  let disposeTheme: (() => void) | null = null;
  const getMainWindow = (): BrowserWindow | null => mainWindow;

  const trustSigner = new ElectronTrustSigner(
    vaultDir,
    cipher,
    createElectronApprovalAuthAdapter(getMainWindow)
  );
  const sidecar = new SolirdSidecar();
  secretVault.onSync((setMap, deleteKeys) => sidecar.syncSecrets(setMap, deleteKeys));

  const computerUse = new ComputerUseHostManager(
    (payload) => sidecar.syncComputerUse(payload),
    process.resourcesPath
  );
  const udsBridge = createUdsBridge(getMainWindow);
  const browserManager = new BrowserViewManager(
    createElectronBrowserGuestFactory(getMainWindow),
    (event) => {
      if (mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(SOLIR_IPC_CHANNELS.BROWSER_EVENT, event);
      }
    },
    MAX_LIVE_BROWSER_VIEWS,
    createElectronBrowserCookieService()
  );
  const macosGlass = new MacOSGlassBackingController<BrowserWindow>(
    loadMacOSGlassAddon({ baseDir: __dirname, resourcesPath: process.resourcesPath })
  );
  const quitGuard = new QuitGuardState();
  const nativeModules = new NativeModulesHost({
    userDataDir,
    secrets: secretVault.createRendererSurface(),
    trust: trustSigner,
    udsBridge,
    computerUse,
    getMainWindow,
    onColorSchemeChanged: (pref) => {
      macosGlass.setAppearance(getMainWindow(), pref);
    },
  });

  const openWindow = (): void => {
    const created = createMainWindow({
      preloadPath: path.join(__dirname, "..", "preload", "index.cjs"),
      useNativeGlass: macosGlass.isAvailable,
      onBeforeShow(win) {
        macosGlass.mountWindow(win);
      },
    });
    mainWindow = created.window;
    disposeTheme = created.disposeThemeListeners;
    mainWindow.on("closed", () => {
      disposeTheme?.();
      disposeTheme = null;
      macosGlass.unmountWindow(mainWindow);
      mainWindow = null;
    });
  };

  const runtime: ShellRuntime = {
    sidecar,
    udsBridge,
    computerUse,
    nativeModules,
    browserManager,
    macosGlass,
    quitGuard,
    getMainWindow,
    openWindow,
    disposeThemeListeners: () => {
      disposeTheme?.();
      disposeTheme = null;
    },
  };

  registerIpcHandlers(runtime);
  installApplicationMenu((action) => dispatchMenuAction(runtime, action));
  await startSidecarAndBridge(sidecar, udsBridge, trustSigner, secretVault);
  openWindow();
  attachAppLifecycle(runtime);
}

void bootstrapElectronApp();
