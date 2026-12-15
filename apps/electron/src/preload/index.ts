import { contextBridge, ipcRenderer } from "electron";
import {
  SOLIR_IPC_CHANNELS,
  type AppshotCaptureMode,
  type AppshotCapturePayload,
  type BrowserBridgeRequest,
  type BrowserBridgeResponse,
  type BrowserViewEvent,
  type DesktopDelightBridge,
  type DictationDictEntry,
  type ElectronHostPlatform,
  type GlassRegionRect,
  type HostSurfaceEvent,
  type LiveDictationEvent,
  type LiveDictationStartResult,
  type NativeContextMenuItem,
  type OfflineDictationResult,
  type OfflineDictationStatus,
  type PtyChunkPayload,
  type SolirElectronBridge,
} from "../shared/bridgeContract";

function resolvePlatform(): ElectronHostPlatform {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function createLinkApi(): SolirElectronBridge["link"] {
  const frameListeners = new Set<(frame: ArrayBuffer) => void>();
  const batchListeners = new Set<(frames: ArrayBuffer[]) => void>();

  ipcRenderer.on(SOLIR_IPC_CHANNELS.LINK_BATCH, (_event, rawFrames: Uint8Array[]) => {
    if (!Array.isArray(rawFrames) || rawFrames.length === 0) return;
    const buffers = rawFrames.map((item) => toArrayBuffer(item));
    for (const cb of batchListeners) {
      cb(buffers);
    }
    for (const ab of buffers) {
      for (const cb of frameListeners) {
        cb(ab);
      }
    }
  });

  return {
    async send(frame: ArrayBuffer) {
      ipcRenderer.send(SOLIR_IPC_CHANNELS.LINK_SEND, new Uint8Array(frame));
    },
    onFrame(cb) {
      frameListeners.add(cb);
      return () => {
        frameListeners.delete(cb);
      };
    },
    onFrameBatch(cb) {
      batchListeners.add(cb);
      return () => {
        batchListeners.delete(cb);
      };
    },
  };
}

function createPtyApi(): SolirElectronBridge["pty"] {
  const chunkListeners = new Set<(chunk: PtyChunkPayload) => void>();
  const batchListeners = new Set<(chunks: PtyChunkPayload[]) => void>();

  ipcRenderer.on(
    SOLIR_IPC_CHANNELS.PTY_BATCH,
    (_event, rawChunks: { sessionId: string; data: Uint8Array }[]) => {
      if (!Array.isArray(rawChunks) || rawChunks.length === 0) return;
      const chunks: PtyChunkPayload[] = rawChunks.map((item) => ({
        sessionId: item.sessionId,
        bytes: toArrayBuffer(item.data),
      }));
      for (const cb of batchListeners) {
        cb(chunks);
      }
      for (const chunk of chunks) {
        for (const cb of chunkListeners) {
          cb(chunk);
        }
      }
    }
  );

  return {
    async send(sessionId: string, bytes: ArrayBuffer) {
      ipcRenderer.send(SOLIR_IPC_CHANNELS.PTY_SEND, {
        sessionId,
        bytes: new Uint8Array(bytes),
      });
    },
    onChunk(cb) {
      chunkListeners.add(cb);
      return () => {
        chunkListeners.delete(cb);
      };
    },
    onChunkBatch(cb) {
      batchListeners.add(cb);
      return () => {
        batchListeners.delete(cb);
      };
    },
  };
}

function createBrowserApi(): SolirElectronBridge["browser"] {
  const listeners = new Set<(event: BrowserViewEvent) => void>();

  ipcRenderer.on(SOLIR_IPC_CHANNELS.BROWSER_EVENT, (_event, payload: BrowserViewEvent) => {
    for (const cb of listeners) {
      cb(payload);
    }
  });

  return {
    invoke(request: BrowserBridgeRequest): Promise<BrowserBridgeResponse> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.BROWSER_INVOKE, request);
    },
    onEvent(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    toggleDevTools(tabId: string): Promise<BrowserBridgeResponse> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.BROWSER_INVOKE, {
        op: "toggleDevTools",
        tabId,
      });
    },
  };
}

function createHostEventsApi(): SolirElectronBridge["hostEvents"] {
  const listeners = new Set<(event: HostSurfaceEvent) => void>();

  ipcRenderer.on(SOLIR_IPC_CHANNELS.HOST_EVENT, (_event, payload: HostSurfaceEvent) => {
    for (const cb of listeners) {
      cb(payload);
    }
  });

  return {
    onEvent(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    showContextMenu(items: readonly NativeContextMenuItem[]): Promise<string | null> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.CONTEXT_MENU, items);
    },
  };
}

function createGlassApi(hasNativeGlass: boolean): SolirElectronBridge["glass"] {
  return {
    setRegions(regions: readonly GlassRegionRect[]): void {
      if (!hasNativeGlass) return;
      ipcRenderer.send(SOLIR_IPC_CHANNELS.GLASS_SET_REGIONS, regions);
    },
  };
}

function createDesktopDelightApi(): DesktopDelightBridge {
  const dictationListeners = new Set<(event: LiveDictationEvent) => void>();
  ipcRenderer.on(SOLIR_IPC_CHANNELS.DICTATION_LIVE_EVENT, (_event, payload: LiveDictationEvent) => {
    for (const cb of dictationListeners) {
      cb(payload);
    }
  });

  return {
    detachTab(tabId: string, kind: string, title: string): Promise<boolean> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.DETACH_TAB, { tabId, kind, title });
    },
    restoreTab(tabId: string): Promise<boolean> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.RESTORE_TAB, { tabId });
    },
    toggleMiniOverlay(): Promise<boolean> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.OVERLAY_TOGGLE);
    },
    submitOverlayPrompt(prompt: string): Promise<void> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.OVERLAY_SUBMIT_PROMPT, { prompt });
    },
    updateTrayStatus(activeRuns: number, pendingApprovals: number): void {
      ipcRenderer.send(SOLIR_IPC_CHANNELS.TRAY_UPDATE_STATUS, { activeRuns, pendingApprovals });
    },
    captureAppshot(mode: AppshotCaptureMode, targetTitle?: string): Promise<AppshotCapturePayload> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.APPSHOT_CAPTURE, { mode, targetTitle });
    },
    getDictationStatus(): Promise<OfflineDictationStatus> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.DICTATION_GET_STATUS);
    },
    setDictationDictionary(
      entries: readonly DictationDictEntry[]
    ): Promise<readonly DictationDictEntry[]> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.DICTATION_SET_DICTIONARY, entries);
    },
    transcribeLocalAudio(textOrWavPath: string): Promise<OfflineDictationResult> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.DICTATION_TRANSCRIBE_LOCAL, {
        input: textOrWavPath,
      });
    },
    startLiveDictation(locale?: string): Promise<LiveDictationStartResult> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.DICTATION_START_LIVE, { locale });
    },
    stopLiveDictation(): Promise<void> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.DICTATION_STOP_LIVE);
    },
    onDictationEvent(cb: (event: LiveDictationEvent) => void): () => void {
      dictationListeners.add(cb);
      return () => {
        dictationListeners.delete(cb);
      };
    },
  };
}

const platform = resolvePlatform();
const hasNativeGlass = ipcRenderer.sendSync(SOLIR_IPC_CHANNELS.GLASS_HAS_NATIVE) === true;

const bridge: SolirElectronBridge = {
  host: "electron",
  platform,
  hasNativeGlass,
  link: createLinkApi(),
  native: {
    invoke(method: string, args?: Record<string, unknown>): Promise<unknown> {
      return ipcRenderer.invoke(SOLIR_IPC_CHANNELS.NATIVE_INVOKE, {
        method,
        args: args ?? {},
      });
    },
  },
  pty: createPtyApi(),
  browser: createBrowserApi(),
  hostEvents: createHostEventsApi(),
  glass: createGlassApi(hasNativeGlass),
  reportActiveWork(activeRuns: number, activePtys: number): void {
    ipcRenderer.send(SOLIR_IPC_CHANNELS.QUIT_GUARD_SET_ACTIVE_WORK, {
      activeRuns,
      activePtys,
    });
  },
  desktopDelight: createDesktopDelightApi(),
};

contextBridge.exposeInMainWorld("solirHost", "electron");
contextBridge.exposeInMainWorld("solirPlatform", platform);
contextBridge.exposeInMainWorld("solirElectronBridge", bridge);
