import type {
  ApprovalPrompt,
  LinkModule,
  NativeModules,
  ThemePreference,
} from "@solir/native-spec";
import {
  parseApprovalDecision,
  parseBooleanField,
  parseComputerUseHostStatus,
  parseOptionalStringField,
  parseStringField,
} from "./bridgeParsers";
import type { WebViewDomHelpers } from "./webviewDomHelpers";

export interface ElectronGlassRegion {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cornerRadius: number;
}

export interface ElectronBridgeSurface {
  readonly host: "electron";
  readonly platform: "macos" | "windows" | "linux";
  readonly hasNativeGlass?: boolean;
  readonly link: {
    send(frame: ArrayBuffer): Promise<void>;
    onFrame(cb: (frame: ArrayBuffer) => void): () => void;
    onFrameBatch(cb: (frames: ArrayBuffer[]) => void): () => void;
  };
  readonly native: {
    invoke(method: string, args?: Record<string, unknown>): Promise<unknown>;
  };
  readonly pty: {
    send(sessionId: string, bytes: ArrayBuffer): Promise<void>;
    onChunk(
      cb: (chunk: { readonly sessionId: string; readonly bytes: ArrayBuffer }) => void
    ): () => void;
    onChunkBatch(
      cb: (chunks: readonly { readonly sessionId: string; readonly bytes: ArrayBuffer }[]) => void
    ): () => void;
  };
  readonly browser: {
    invoke(request: Record<string, unknown>): Promise<unknown>;
    onEvent(cb: (event: Record<string, unknown>) => void): () => void;
    toggleDevTools?(tabId: string): Promise<unknown> | void;
  };
  readonly hostEvents: {
    onEvent(cb: (event: Record<string, unknown>) => void): () => void;
    showContextMenu(
      items: readonly {
        readonly id: string;
        readonly label: string;
        readonly enabled?: boolean;
        readonly type?: "normal" | "separator";
      }[]
    ): Promise<string | null>;
  };
  readonly glass?: {
    setRegions(regions: readonly ElectronGlassRegion[]): void;
  };
  readonly reportActiveWork?: (activeRuns: number, activePtys: number) => void;
}

interface ElectronBridgeWindow {
  solirHost?: string;
  solirElectronBridge?: ElectronBridgeSurface;
}

export function getElectronBridge(): ElectronBridgeSurface | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as ElectronBridgeWindow;
  if (win.solirHost !== "electron") return null;
  const bridge = win.solirElectronBridge;
  if (!bridge || bridge.host !== "electron") return null;
  return bridge;
}

export function isElectronNativeHost(): boolean {
  return getElectronBridge() !== null;
}

function bytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function createElectronDesktopModule(bridge: ElectronBridgeSurface): NativeModules["desktop"] {
  const invoke = (method: string, args?: Record<string, unknown>) =>
    bridge.native.invoke(method, args);

  return {
    file: {
      async pickDirectory() {
        const raw = await invoke("file.pickDirectory").catch(() => null);
        return parseOptionalStringField(raw, "path");
      },
      async openInHost(path: string, app?: string) {
        const args: Record<string, unknown> = { path };
        if (app !== undefined) {
          args.app = app;
        }
        await invoke("file.openInHost", args).catch(() => null);
      },
    },
    computerUse: {
      async status() {
        const raw = await invoke("computerUse.status").catch(() => null);
        return parseComputerUseHostStatus(raw);
      },
      async setEnabled(enabled: boolean) {
        const raw = await invoke("computerUse.setEnabled", { enabled }).catch(() => null);
        return parseComputerUseHostStatus(raw);
      },
      async requestPermissions() {
        const raw = await invoke("computerUse.requestPermissions").catch(() => null);
        return parseComputerUseHostStatus(raw);
      },
    },
  };
}

export function createElectronNativeModules(dom: WebViewDomHelpers): NativeModules | null {
  const bridge = getElectronBridge();
  if (!bridge) return null;

  const invoke = (method: string, args?: Record<string, unknown>) =>
    bridge.native.invoke(method, args);
  const l1Cache = new Map<string, ArrayBuffer>();

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      await bridge.link.send(frame);
    },
    onFrame(cb) {
      if (typeof bridge.link.onFrameBatch === "function") {
        return bridge.link.onFrameBatch((frames) => {
          for (const frame of frames) {
            cb(frame);
          }
        });
      }
      return bridge.link.onFrame(cb);
    },
  };

  return {
    cache: {
      async get(handle) {
        const hit = l1Cache.get(handle);
        if (hit) return hit;
        const raw = await invoke("cache.get", { handle }).catch(() => null);
        const bytesBase64 = parseOptionalStringField(raw, "bytesBase64");
        if (!bytesBase64) return null;
        const ab = base64ToArrayBuffer(bytesBase64);
        l1Cache.set(handle, ab);
        return ab;
      },
      async put(handle, bytes) {
        l1Cache.set(handle, bytes);
        await invoke("cache.put", { handle, bytesBase64: bytesToBase64(bytes) }).catch(() => null);
      },
      async evict(handle) {
        l1Cache.delete(handle);
        await invoke("cache.evict", { handle }).catch(() => null);
      },
    },
    storage: {
      getString: (key) => dom.storage.getString(key),
      setString: (key, value) => {
        dom.storage.setString(key, value);
        void invoke("storage.setString", { key, value }).catch(() => null);
      },
      remove: (key) => {
        dom.storage.remove(key);
        void invoke("storage.remove", { key }).catch(() => null);
      },
    },
    hostUI: {
      setColorScheme(pref: ThemePreference) {
        dom.hostUI.setColorScheme(pref);
        void invoke("hostUI.setColorScheme", { pref }).catch(() => null);
      },
      async copyToClipboard(text: string) {
        await invoke("hostUI.copyToClipboard", { text }).catch(() =>
          dom.hostUI.copyToClipboard(text)
        );
      },
      notify(title: string, body: string) {
        void invoke("hostUI.notify", { title, body }).catch(() => null);
      },
    },
    link,
    secureStorage: {
      async hasKey(key: string) {
        const raw = await invoke("secureStorage.hasKey", { key }).catch(() => null);
        return parseBooleanField(raw, "exists");
      },
      async setSecret(key: string, value: string) {
        await invoke("secureStorage.setSecret", { key, value });
      },
      async deleteSecret(key: string) {
        await invoke("secureStorage.deleteSecret", { key });
      },
    },
    trust: {
      async publicKey() {
        const raw = await invoke("trust.publicKey").catch(() => null);
        return parseStringField(raw, "publicKeyHex");
      },
      async authorize(prompt: ApprovalPrompt) {
        const raw = await invoke("trust.authorize", { prompt });
        return parseApprovalDecision(raw);
      },
    },
    desktop: createElectronDesktopModule(bridge),
  };
}
