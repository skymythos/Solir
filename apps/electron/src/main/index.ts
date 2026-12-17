import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, ipcMain, powerMonitor } from "electron";
import { SOLIR_IPC_CHANNELS } from "../shared/bridgeContract";
import { parseBrowserRequest } from "./browserIpcParser";
import { MAX_LIVE_BROWSER_VIEWS } from "./browserPolicy";
import { BrowserViewManager } from "./browserViewManager";
import { createElectronBrowserCookieService } from "./chromeCookieImporter";
import { ComputerUseHostManager } from "./computerUseHost";
import {
  attachSecondInstanceDeepLinks,
  mountEarlyDeepLinkListener,
  registerDeepLinkClient,
  setupMainHostAndDeepLinks,
} from "./deepLinkHost";
import { createDesktopDelightRuntime, type DesktopDelightRuntime } from "./desktopDelightIpc";
import type { DetachedWindowManager } from "./detachedWindowManager";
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
import { broadcastToWindows } from "./windowBroadcast";
import { sendHostSurfaceEvent } from "./windowManager";

registerSolirPrivilegedScheme();

const deepLinkChannel = mountEarlyDeepLinkListener();

interface ShellRuntime {
  readonly udsBridge: UdsBinaryBridge;
  readonly nativeModules: NativeModulesHost;
  readonly browserManager: BrowserViewManager;
  readonly macosGlass: MacOSGlassBackingController<BrowserWindow>;
  readonly quitGuard: QuitGuardState;
  readonly desktopDelight: DesktopDelightRuntime;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly openWindow: () => void;
  readonly onSystemResume: () => void;
  readonly teardown: () => Promise<void>;
}

function resolveCanvasDistDir(): string {
  const fallback = path.resolve(__dirname, "..", "..", "..", "canvas", "dist");
  const candidates = [
    path.join(process.resourcesPath, "app", "canvas-dist"),
    path.join(process.resourcesPath, "canvas-dist"),
    path.resolve(__dirname, "..", "..", "canvas-dist"),
    fallback,
    path.resolve(process.cwd(), "apps", "canvas", "dist"),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, "index.html"))) ?? fallback;
}

function registerIpcHandlers(runtime: ShellRuntime): void {
  ipcMain.handle(SOLIR_IPC_CHANNELS.NATIVE_INVOKE, async (_ev, raw) =>
    runtime.nativeModules.dispatch(parseNativeInvokeEnvelope(raw))
  );
  ipcMain.on(SOLIR_IPC_CHANNELS.LINK_SEND, (_ev, raw) =>
    runtime.udsBridge.sendFrame(parseBinaryPayload(raw))
  );
  ipcMain.on(SOLIR_IPC_CHANNELS.PTY_SEND, (_ev, raw) => {
    const parsed = parsePtySendEnvelope(raw);
    runtime.udsBridge.sendPtyChunk(parsed.sessionId, parsed.bytes);
  });
  ipcMain.handle(SOLIR_IPC_CHANNELS.BROWSER_INVOKE, async (_ev, raw) =>
    runtime.browserManager.handleRequest(parseBrowserRequest(raw))
  );
  ipcMain.handle(SOLIR_IPC_CHANNELS.CONTEXT_MENU, async (_ev, raw) =>
    popupContextMenu(runtime.getMainWindow(), parseContextMenuItems(raw))
  );
  ipcMain.on(SOLIR_IPC_CHANNELS.GLASS_HAS_NATIVE, (ev) => {
    ev.returnValue = runtime.macosGlass.isAvailable;
  });
  ipcMain.on(SOLIR_IPC_CHANNELS.GLASS_SET_REGIONS, (ev, rawRegions: unknown) => {
    const win = BrowserWindow.fromWebContents(ev.sender) ?? runtime.getMainWindow();
    runtime.macosGlass.setGlassRegions(win, parseGlassRegions(rawRegions));
  });
  ipcMain.on(SOLIR_IPC_CHANNELS.QUIT_GUARD_SET_ACTIVE_WORK, (_ev, raw: unknown) =>
    runtime.quitGuard.setActiveWork(parseActiveWorkPayload(raw))
  );
  runtime.desktopDelight.registerIpcHandlers();
}

function attachAppLifecycle(runtime: ShellRuntime): void {
  powerMonitor.on("resume", runtime.onSystemResume);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) runtime.openWindow();
  });
  app.on(
    "before-quit",
    createBeforeQuitHandler({
      quitGuard: runtime.quitGuard,
      confirmQuit: (counts) => confirmQuitWithActiveWork(runtime.getMainWindow(), counts),
      teardown: runtime.teardown,
      quitApp: () => app.quit(),
    })
  );
  attachSecondInstanceDeepLinks(deepLinkChannel, runtime.getMainWindow);
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
}

function sendIfAlive(win: BrowserWindow | null, channel: string, payload: unknown): void {
  if (win !== null && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function createUdsBridge(getBroadcastWindows: () => readonly BrowserWindow[]): UdsBinaryBridge {
  return new UdsBinaryBridge({
    onBatch(batch) {
      const targets = getBroadcastWindows();
      if (batch.linkFrames.length > 0) {
        broadcastToWindows(targets, SOLIR_IPC_CHANNELS.LINK_BATCH, batch.linkFrames);
      }
      if (batch.ptyChunks.length > 0) {
        broadcastToWindows(targets, SOLIR_IPC_CHANNELS.PTY_BATCH, batch.ptyChunks);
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
      onPersistSecrets: (setMap, deleteKeys) => secretVault.persistFromDaemon(setMap, deleteKeys),
    });
    await udsBridge.connect(banner.socket, sidecar.bootSecret);
  } catch (err) {
    process.stderr.write(`solir-electron: sidecar bootstrap warning: ${String(err)}\n`);
  }
}

async function bootstrapElectronApp(): Promise<void> {
  await app.whenReady();
  if (process.env.SOLIR_ENABLE_A11Y === "1") app.setAccessibilitySupportEnabled(true);
  registerDeepLinkClient();
  mountSolirProtocolHandler(resolveCanvasDistDir());
  const userDataDir = app.getPath("userData");
  const vaultDir = path.join(userDataDir, "vault");
  const preloadPath = path.join(__dirname, "..", "preload", "index.cjs");
  const cipher = createElectronSafeStorageCipher();
  const secretVault = new SecretCustodyVault(vaultDir, cipher);
  const macosGlass = new MacOSGlassBackingController<BrowserWindow>(
    loadMacOSGlassAddon({ baseDir: __dirname, resourcesPath: process.resourcesPath })
  );
  let detachedManager: DetachedWindowManager<BrowserWindow> | null = null;
  const { host, deepLinks } = setupMainHostAndDeepLinks(
    preloadPath,
    userDataDir,
    macosGlass,
    () => detachedManager?.getAllWindows() ?? []
  );
  const { getMainWindow, getBroadcastWindows } = host;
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
  const udsBridge = createUdsBridge(getBroadcastWindows);
  const browserManager = new BrowserViewManager(
    createElectronBrowserGuestFactory(getMainWindow),
    (ev) => sendIfAlive(getMainWindow(), SOLIR_IPC_CHANNELS.BROWSER_EVENT, ev),
    MAX_LIVE_BROWSER_VIEWS,
    createElectronBrowserCookieService()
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
      for (const win of getBroadcastWindows()) macosGlass.setAppearance(win, pref);
    },
  });
  const desktopDelight = createDesktopDelightRuntime({
    preloadPath,
    useNativeGlass: macosGlass.isAvailable,
    onBeforeShowWindow: (win) => macosGlass.mountWindow(win),
    getMainWindow,
    openMainWindow: host.openWindow,
    quitApp: () => app.quit(),
  });
  detachedManager = desktopDelight.detachedWindows;
  const onSystemResume = (): void => sidecar.notifySystemWake();
  const runtime: ShellRuntime = {
    udsBridge,
    nativeModules,
    browserManager,
    macosGlass,
    quitGuard,
    desktopDelight,
    getMainWindow,
    openWindow: host.openWindow,
    onSystemResume,
    teardown: async () => {
      powerMonitor.off("resume", onSystemResume);
      desktopDelight.disposeAll();
      host.disposeThemeListeners();
      macosGlass.disposeAll();
      await browserManager.disposeAll();
      computerUse.stop();
      udsBridge.close();
      await sidecar.stop();
    },
  };
  registerIpcHandlers(runtime);
  installApplicationMenu((action) =>
    sendHostSurfaceEvent(getMainWindow(), { type: "menuAction", action })
  );
  await startSidecarAndBridge(sidecar, udsBridge, trustSigner, secretVault);
  host.openWindow();
  deepLinkChannel.attachDispatcher(deepLinks.dispatchUrl, process.argv);
  desktopDelight.mountGlobalControls();
  attachAppLifecycle(runtime);
}

void bootstrapElectronApp();
