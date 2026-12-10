import fs from "node:fs";
import path from "node:path";
import { app, BrowserWindow, ipcMain } from "electron";
import { SOLIR_IPC_CHANNELS } from "../shared/bridgeContract";
import { parseBrowserRequest } from "./browserIpcParser";
import { BrowserViewManager } from "./browserViewManager";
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
import { installApplicationMenu, popupContextMenu } from "./nativeMenu";
import { NativeModulesHost } from "./nativeModulesHost";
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
    if (fs.existsSync(path.join(candidate, "index.html"))) {
      return candidate;
    }
  }
  return path.resolve(__dirname, "..", "..", "..", "canvas", "dist");
}

function registerIpcHandlers(runtime: ShellRuntime): void {
  ipcMain.handle(SOLIR_IPC_CHANNELS.NATIVE_INVOKE, async (_event, rawEnvelope) => {
    const command = parseNativeInvokeEnvelope(rawEnvelope);
    return runtime.nativeModules.dispatch(command);
  });

  ipcMain.on(SOLIR_IPC_CHANNELS.LINK_SEND, (_event, rawFrame) => {
    runtime.udsBridge.sendFrame(parseBinaryPayload(rawFrame));
  });

  ipcMain.on(SOLIR_IPC_CHANNELS.PTY_SEND, (_event, rawPayload) => {
    const parsed = parsePtySendEnvelope(rawPayload);
    runtime.udsBridge.sendPtyChunk(parsed.sessionId, parsed.bytes);
  });

  ipcMain.handle(SOLIR_IPC_CHANNELS.BROWSER_INVOKE, async (_event, rawRequest) => {
    const parsed = parseBrowserRequest(rawRequest);
    return runtime.browserManager.handleRequest(parsed);
  });

  ipcMain.handle(SOLIR_IPC_CHANNELS.CONTEXT_MENU, async (_event, rawItems) => {
    const items = parseContextMenuItems(rawItems);
    return popupContextMenu(runtime.getMainWindow(), items);
  });
}

function attachAppLifecycle(runtime: ShellRuntime): void {
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      runtime.openWindow();
    }
  });

  let quitting = false;
  app.on("before-quit", (event) => {
    if (quitting) return;
    quitting = true;
    event.preventDefault();
    void (async () => {
      runtime.disposeThemeListeners();
      await runtime.browserManager.disposeAll();
      runtime.computerUse.stop();
      runtime.udsBridge.close();
      await runtime.sidecar.stop();
      app.quit();
    })();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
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

  const udsBridge = new UdsBinaryBridge({
    onBatch(batch) {
      if (mainWindow === null || mainWindow.isDestroyed()) return;
      if (batch.linkFrames.length > 0) {
        mainWindow.webContents.send(SOLIR_IPC_CHANNELS.LINK_BATCH, batch.linkFrames);
      }
      if (batch.ptyChunks.length > 0) {
        mainWindow.webContents.send(SOLIR_IPC_CHANNELS.PTY_BATCH, batch.ptyChunks);
      }
    },
  });

  const nativeModules = new NativeModulesHost({
    userDataDir,
    secrets: secretVault.createRendererSurface(),
    trust: trustSigner,
    udsBridge,
    computerUse,
    getMainWindow,
  });

  const browserManager = new BrowserViewManager(
    createElectronBrowserGuestFactory(getMainWindow),
    (event) => {
      if (mainWindow === null || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send(SOLIR_IPC_CHANNELS.BROWSER_EVENT, event);
    }
  );

  const openWindow = (): void => {
    const created = createMainWindow({
      preloadPath: path.join(__dirname, "..", "preload", "index.cjs"),
    });
    mainWindow = created.window;
    disposeTheme = created.disposeThemeListeners;
    mainWindow.on("closed", () => {
      disposeTheme?.();
      disposeTheme = null;
      mainWindow = null;
    });
  };

  const runtime: ShellRuntime = {
    sidecar,
    udsBridge,
    computerUse,
    nativeModules,
    browserManager,
    getMainWindow,
    openWindow,
    disposeThemeListeners: () => {
      disposeTheme?.();
      disposeTheme = null;
    },
  };

  registerIpcHandlers(runtime);
  installApplicationMenu((action) => {
    sendHostSurfaceEvent(getMainWindow(), { type: "menuAction", action });
  });

  try {
    const banner = await sidecar.start({
      devicePubKey: trustSigner.publicKeyHex,
      hostName: "Electron",
      initialSecrets: secretVault.exportAllForSidecar(),
      resourcesPath: process.resourcesPath,
      repoRoot: path.resolve(__dirname, "..", "..", "..", ".."),
    });
    await udsBridge.connect(banner.socket, sidecar.bootSecret);
  } catch (err) {
    process.stderr.write(`solir-electron: sidecar bootstrap warning: ${String(err)}\n`);
  }

  openWindow();
  attachAppLifecycle(runtime);
}

void bootstrapElectronApp();
