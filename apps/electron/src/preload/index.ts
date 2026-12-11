import { contextBridge, ipcRenderer } from "electron";
import {
  SOLIR_IPC_CHANNELS,
  type BrowserBridgeRequest,
  type BrowserBridgeResponse,
  type BrowserViewEvent,
  type DetailBounds,
  type ElectronHostPlatform,
  type HostSurfaceEvent,
  type NativeContextMenuItem,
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

function isDetailBounds(raw: unknown): raw is DetailBounds {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  return (
    typeof rec.x === "number" &&
    typeof rec.y === "number" &&
    typeof rec.width === "number" &&
    typeof rec.height === "number"
  );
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

function createComponentApi(hasNativeChrome: boolean): SolirElectronBridge["component"] {
  const intentListeners = new Set<(intent: Record<string, unknown>) => void>();
  const boundsListeners = new Set<(bounds: DetailBounds) => void>();
  let latestBounds: DetailBounds | null = null;

  ipcRenderer.on(SOLIR_IPC_CHANNELS.CHROME_INTENT, (_event, rawIntent: Record<string, unknown>) => {
    for (const cb of intentListeners) {
      cb(rawIntent);
    }
  });

  ipcRenderer.on(SOLIR_IPC_CHANNELS.CHROME_DETAIL_BOUNDS, (_event, rawBounds: unknown) => {
    if (!isDetailBounds(rawBounds)) return;
    latestBounds = rawBounds;
    for (const cb of boundsListeners) {
      cb(rawBounds);
    }
  });

  return {
    async updateProjection(json: string): Promise<void> {
      if (!hasNativeChrome) return;
      await ipcRenderer.invoke(SOLIR_IPC_CHANNELS.CHROME_UPDATE_PROJECTION, json);
    },
    onIntent(cb) {
      intentListeners.add(cb);
      return () => {
        intentListeners.delete(cb);
      };
    },
    onDetailBounds(cb) {
      boundsListeners.add(cb);
      if (latestBounds !== null) {
        cb(latestBounds);
      } else if (hasNativeChrome) {
        void ipcRenderer
          .invoke(SOLIR_IPC_CHANNELS.CHROME_GET_DETAIL_BOUNDS)
          .then((fetched: unknown) => {
            if (!isDetailBounds(fetched)) return;
            latestBounds = fetched;
            if (boundsListeners.has(cb)) cb(fetched);
          });
      }
      return () => {
        boundsListeners.delete(cb);
      };
    },
  };
}

const platform = resolvePlatform();
const hasNativeChrome = ipcRenderer.sendSync(SOLIR_IPC_CHANNELS.CHROME_HAS_NATIVE) === true;

const bridge: SolirElectronBridge = {
  host: "electron",
  platform,
  hasNativeChrome,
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
  component: createComponentApi(hasNativeChrome),
};

contextBridge.exposeInMainWorld("solirHost", "electron");
contextBridge.exposeInMainWorld("solirPlatform", platform);
if (hasNativeChrome) {
  contextBridge.exposeInMainWorld("solirRegisteredComponents", [
    "solir.sidebar",
    "solir.toolbar",
    "solir.composer",
  ]);
}
contextBridge.exposeInMainWorld("solirElectronBridge", bridge);
