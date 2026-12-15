// macOS SwiftUI WKWebView Single-Channel Bridge Client (`window.webkit.messageHandlers.solirBridge`)
// Implements full NativeBaseModules (16) + Desktop FileModule (2) over one channel.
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
  parseMacOSBridgePacket,
  parseOptionalStringField,
  parseStringField,
} from "./bridgeParsers";
import type { WebViewDomHelpers } from "./webviewDomHelpers";

interface MacOSBridgeHandler {
  postMessage: (msg: Record<string, unknown>) => void;
}

interface MacOSBridgeWindow {
  solirHost?: string;
  webkit?: { messageHandlers?: { solirBridge?: MacOSBridgeHandler } };
  solirBridgeReceive?: (packet: unknown) => void;
}

function getMacOSBridge(): MacOSBridgeHandler | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as MacOSBridgeWindow;
  if (win.solirHost !== "macos-swiftui") return null;
  return win.webkit?.messageHandlers?.solirBridge ?? null;
}

export function isMacOSNativeHost(): boolean {
  return getMacOSBridge() !== null;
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

function postToSolirBridge(bridge: MacOSBridgeHandler, envelope: Record<string, unknown>): void {
  Reflect.apply(bridge.postMessage, bridge, [envelope]);
}

function createBridgeDispatcher(bridge: MacOSBridgeHandler) {
  let seq = 0;
  const pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (err: Error) => void }
  >();
  const linkListeners = new Set<(frame: ArrayBuffer) => void>();

  const win = window as unknown as MacOSBridgeWindow;
  win.solirBridgeReceive = (rawPacket) => {
    const packet = parseMacOSBridgePacket(rawPacket);
    if (!packet) return;
    if (packet.channel === "link") {
      const ab = base64ToArrayBuffer(packet.frameBase64);
      for (const cb of linkListeners) cb(ab);
      return;
    }
    const waiter = pending.get(packet.id);
    if (!waiter) return;
    pending.delete(packet.id);
    if (packet.error !== null) {
      waiter.reject(new Error(packet.error));
      return;
    }
    waiter.resolve(packet.result);
  };

  const invoke = (method: string, args: Record<string, unknown> = {}): Promise<unknown> => {
    seq += 1;
    const id = `mac-${seq}`;
    return new Promise<unknown>((resolve, reject) => {
      pending.set(id, { resolve, reject });
      postToSolirBridge(bridge, { channel: "native", id, method, args });
    });
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      postToSolirBridge(bridge, { channel: "link", frameBase64: bytesToBase64(frame) });
    },
    onFrame(cb) {
      linkListeners.add(cb);
      return () => {
        linkListeners.delete(cb);
      };
    },
  };

  return { invoke, link };
}

function createMacOSDesktopModule(
  invoke: (method: string, args?: Record<string, unknown>) => Promise<unknown>
): NativeModules["desktop"] {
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

export function createMacOSNativeModules(dom: WebViewDomHelpers): NativeModules | null {
  const bridge = getMacOSBridge();
  if (!bridge) return null;
  const { invoke, link } = createBridgeDispatcher(bridge);
  const l1Cache = new Map<string, ArrayBuffer>();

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
        const raw = await invoke("secureStorage.setSecret", { key, value });
        if (!parseBooleanField(raw, "ok")) {
          throw new Error("Failed to save secret to macOS Keychain");
        }
      },
      async deleteSecret(key: string) {
        const raw = await invoke("secureStorage.deleteSecret", { key });
        if (!parseBooleanField(raw, "ok")) {
          throw new Error("Failed to delete secret from macOS Keychain");
        }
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
    desktop: createMacOSDesktopModule(invoke),
  };
}
