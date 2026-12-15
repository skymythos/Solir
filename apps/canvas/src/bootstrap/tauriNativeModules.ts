import type {
  ApprovalPrompt,
  LinkModule,
  NativeModules,
  SecureStorageModule,
  ThemePreference,
  TrustModule,
} from "@solir/native-spec";
import { createDevNativeModules } from "@solir/dev-host-modules";
import {
  parseApprovalDecision,
  parseBooleanField,
  parseComputerUseHostStatus,
  parseOptionalStringField,
} from "./bridgeParsers";
import { createElectronNativeModules } from "./electronNativeModules";
import { createMacOSNativeModules } from "./macosNativeModules";
import { createWebViewDomHelpers, type WebViewDomHelpers } from "./webviewDomHelpers";

interface TauriInvokeOptions {
  headers?: Record<string, string>;
}

interface TauriInternals {
  invoke: <T = unknown>(
    cmd: string,
    args?: Record<string, unknown> | ArrayBuffer | Uint8Array,
    options?: TauriInvokeOptions
  ) => Promise<T>;
}

function getTauriInternals(): TauriInternals | null {
  if (typeof window === "undefined") return null;
  const host = (window as unknown as Record<string, unknown>).solirHost;
  const internals = (window as unknown as Record<string, unknown>)["__TAURI_INTERNALS__"] as
    | TauriInternals
    | undefined;
  if (host === "tauri-2" && internals && typeof internals.invoke === "function") {
    return internals;
  }
  return null;
}

export function isTauriDesktopHost(): boolean {
  return getTauriInternals() !== null;
}

export function syncTauriNativeI18n(packet: Record<string, unknown>): void {
  const tauri = getTauriInternals();
  if (!tauri) return;
  void tauri.invoke("sync_native_i18n", { packet }).catch(() => null);
}

function createTauriCacheModule(tauri: TauriInternals): NativeModules["cache"] {
  const l1Cache = new Map<string, ArrayBuffer>();
  return {
    async get(handle) {
      const hit = l1Cache.get(handle);
      if (hit) return hit;
      const raw = await tauri
        .invoke<ArrayBuffer>("cache_get_raw", { handle })
        .catch(() => new ArrayBuffer(0));
      if (raw.byteLength === 0) return null;
      l1Cache.set(handle, raw);
      return raw;
    },
    async put(handle, bytes) {
      l1Cache.set(handle, bytes);
      await tauri
        .invoke<number>("cache_put_raw", bytes, { headers: { "x-solir-handle": handle } })
        .catch(() => 0);
    },
    async evict(handle) {
      l1Cache.delete(handle);
      await tauri
        .invoke("stave_native_invoke", { method: "cache.evict", args: { handle } })
        .catch(() => null);
    },
  };
}

function createTauriSecretsModule(tauri: TauriInternals): SecureStorageModule {
  return {
    async hasKey(key) {
      const raw = await tauri
        .invoke("stave_native_invoke", {
          method: "secureStorage.hasKey",
          args: { key },
        })
        .catch(() => null);
      return parseBooleanField(raw, "exists");
    },
    async setSecret(key, value) {
      await tauri.invoke("stave_native_invoke", {
        method: "secureStorage.setSecret",
        args: { key, value },
      });
    },
    async deleteSecret(key) {
      await tauri.invoke("stave_native_invoke", {
        method: "secureStorage.deleteSecret",
        args: { key },
      });
    },
  };
}

function createTauriHostUIModule(
  tauri: TauriInternals,
  domHostUI: WebViewDomHelpers["hostUI"]
): NativeModules["hostUI"] {
  return {
    setColorScheme(pref: ThemePreference) {
      domHostUI.setColorScheme(pref);
      void tauri
        .invoke("stave_native_invoke", { method: "hostUI.setColorScheme", args: { pref } })
        .catch(() => null);
    },
    async copyToClipboard(text: string) {
      await domHostUI.copyToClipboard(text);
      await tauri
        .invoke("stave_native_invoke", { method: "hostUI.copyToClipboard", args: { text } })
        .catch(() => null);
    },
    notify(title: string, body: string) {
      void tauri
        .invoke("stave_native_invoke", { method: "hostUI.notify", args: { title, body } })
        .catch(() => null);
    },
  };
}

function createTauriLinkModule(tauri: TauriInternals): LinkModule {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  if (typeof window !== "undefined") {
    const win = window as unknown as { solirEmitLinkFrame?: (b64: unknown) => void };
    win.solirEmitLinkFrame = (b64: unknown) => {
      if (typeof b64 !== "string") return;
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      for (const cb of listeners) cb(out.buffer);
    };
  }
  return {
    async send(frame: ArrayBuffer) {
      await tauri.invoke("link_send_raw", frame);
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

function createTauriTrustModule(tauri: TauriInternals): TrustModule {
  return {
    async publicKey() {
      const raw = await tauri.invoke("trust_public_key").catch(() => "");
      if (typeof raw === "string") return raw;
      return "";
    },
    async authorize(prompt: ApprovalPrompt) {
      const raw = await tauri.invoke("trust_authorize", { prompt });
      return parseApprovalDecision(raw);
    },
  };
}

export function createHostNativeModules(): NativeModules {
  const dom = createWebViewDomHelpers();
  const electron = createElectronNativeModules(dom);
  if (electron) {
    return electron;
  }
  const macos = createMacOSNativeModules(dom);
  if (macos) {
    return macos;
  }
  const tauri = getTauriInternals();
  if (!tauri) {
    const devHost = createDevNativeModules(dom);
    if (devHost) {
      return devHost;
    }
    throw new Error(
      "Solir canvas requires a native desktop or mobile host (Electron, macOS, Tauri, iOS, or Android)"
    );
  }
  const platform = (window as unknown as Record<string, unknown>).solirPlatform;
  if (typeof platform === "string" && typeof document !== "undefined") {
    document.documentElement.dataset.solirImmersive = platform;
  }

  return {
    cache: createTauriCacheModule(tauri),
    storage: {
      getString: (key) => dom.storage.getString(key),
      setString: (key, value) => {
        dom.storage.setString(key, value);
        void tauri
          .invoke("stave_native_invoke", { method: "storage.setString", args: { key, value } })
          .catch(() => null);
      },
      remove: (key) => {
        dom.storage.remove(key);
        void tauri
          .invoke("stave_native_invoke", { method: "storage.remove", args: { key } })
          .catch(() => null);
      },
    },
    hostUI: createTauriHostUIModule(tauri, dom.hostUI),
    link: createTauriLinkModule(tauri),
    secureStorage: createTauriSecretsModule(tauri),
    trust: createTauriTrustModule(tauri),
    desktop: {
      file: {
        async pickDirectory() {
          const raw = await tauri
            .invoke("stave_native_invoke", {
              method: "file.pickDirectory",
              args: {},
            })
            .catch(() => null);
          return parseOptionalStringField(raw, "path");
        },
        async openInHost(path: string, app?: string) {
          const args: Record<string, unknown> = { path };
          if (app !== undefined) {
            args.app = app;
          }
          await tauri
            .invoke("stave_native_invoke", { method: "file.openInHost", args })
            .catch(() => null);
        },
      },
      computerUse: {
        async status() {
          const raw = await tauri
            .invoke("stave_native_invoke", { method: "computerUse.status", args: {} })
            .catch(() => null);
          return parseComputerUseHostStatus(raw);
        },
        async setEnabled(enabled: boolean) {
          const raw = await tauri
            .invoke("stave_native_invoke", { method: "computerUse.setEnabled", args: { enabled } })
            .catch(() => null);
          return parseComputerUseHostStatus(raw);
        },
        async requestPermissions() {
          const raw = await tauri
            .invoke("stave_native_invoke", {
              method: "computerUse.requestPermissions",
              args: {},
            })
            .catch(() => null);
          return parseComputerUseHostStatus(raw);
        },
      },
    },
  };
}
