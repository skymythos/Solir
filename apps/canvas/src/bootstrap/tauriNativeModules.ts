import { createTauriBrowser } from "./tauriBrowser";
import { createTauriApproval } from "./tauriApproval";
import type {
  DesktopDelightBridge,
  WindowCloseBridge,
  WindowCloseRequest,
} from "@solir/native-spec";
import type { LinkModule, NativeModules } from "@solir/native-spec";
import { base64ToArrayBuffer, createDesktopModules } from "./desktopNativeModules";
import type { WebViewDomHelpers } from "./webviewDomHelpers";

const hexByteWidth = 2;
const nativeMethod = {
  cacheEvict: "cache.evict",
  trustPublicKey: "trust.publicKey",
  trustAuthorize: "trust.authorize",
} as const;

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

export function getTauriInternals(): TauriInternals | null {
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

export function syncTauriNativeI18n(packet: object): void {
  const tauri = getTauriInternals();
  if (!tauri) return;
  void tauri.invoke("sync_native_i18n", { packet }).catch(() => null);
}

function createTauriCacheModule(tauri: TauriInternals): NativeModules["cache"] {
  return {
    async get(handle) {
      const raw = await tauri
        .invoke<ArrayBuffer>("cache_get_raw", { handle })
        .catch(() => new ArrayBuffer(0));
      if (raw.byteLength === 0) return null;
      return raw;
    },
    async put(handle, bytes) {
      await tauri
        .invoke<number>("cache_put_raw", bytes, { headers: { "x-solir-handle": handle } })
        .catch(() => 0);
    },
    async evict(handle) {
      await tauri
        .invoke("stave_native_invoke", { method: nativeMethod.cacheEvict, args: { handle } })
        .catch(() => null);
    },
  };
}

function createTauriLinkModule(
  tauri: TauriInternals,
  observe: (frame: Uint8Array) => void
): LinkModule {
  const listeners = new Map<(frame: ArrayBuffer) => void, (() => void) | undefined>();
  if (typeof window !== "undefined") {
    const win = window as unknown as { solirEmitLinkFrame?: (b64: unknown) => void };
    win.solirEmitLinkFrame = (b64: unknown) => {
      if (b64 === null) {
        for (const closed of listeners.values()) closed?.();
        return;
      }
      if (typeof b64 !== "string") return;
      const frame = base64ToArrayBuffer(b64);
      observe(new Uint8Array(frame));
      for (const cb of listeners.keys()) cb(frame);
    };
  }
  return {
    async send(frame: ArrayBuffer) {
      await tauri.invoke("link_send_raw", frame);
    },
    onFrame(cb, onClosed) {
      listeners.set(cb, onClosed);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}

export function createTauriNativeModules(dom: WebViewDomHelpers): NativeModules | null {
  const tauri = getTauriInternals();
  if (!tauri) return null;
  const approval = createTauriApproval(tauri);
  const platform = Reflect.get(window, "solirPlatform");
  const root = document.documentElement;
  root.dataset.solirHost = "tauri-2";
  if (typeof platform === "string") root.dataset.solirPlatform = platform;
  if (platform === "macos") root.dataset.solirImmersive = platform;
  if (hasTauriGlass()) root.dataset.solirNativeGlass = "macos";
  const invoke = async (method: string, args: Record<string, unknown> = {}) => {
    if (method === nativeMethod.trustPublicKey)
      return { publicKeyHex: await tauri.invoke("trust_public_key") };
    if (method === nativeMethod.trustAuthorize) return approval.authorize(args.prompt);
    return tauri.invoke("stave_native_invoke", { method, args });
  };
  const native = createDesktopModules(
    dom,
    invoke,
    createTauriLinkModule(tauri, approval.observe),
    createTauriCacheModule(tauri)
  );

  const file = native.desktop.file;
  if (file)
    file.saveCopy = (name, bytes) => {
      const encoded = Array.from(new TextEncoder().encode(name), (value) =>
        value.toString(16).padStart(hexByteWidth, "0")
      ).join("");
      return tauri.invoke<boolean>("save_workspace_copy", bytes, {
        headers: { "x-solir-filename": encoded },
      });
    };

  const desktop = {
    ...native.desktop,
    ...desktopActions(tauri),
    appFrame:
      (platform === "windows" && "http://solir-mcp.localhost/frame") ||
      "solir-mcp://localhost/frame",
    browser: createTauriBrowser(tauri.invoke),
  };
  if (new URLSearchParams(window.location.search).get("detached") === "1")
    return { ...native, desktop: { ...desktop, detachTab: undefined } };
  if (!hasTauriGlass()) return { ...native, desktop };
  return {
    ...native,
    desktop: {
      ...desktop,
      setGlassRegions(regions) {
        void tauri.invoke("glass_set_regions", { regions });
      },
    },
  };
}

export function hasTauriGlass() {
  return isTauriDesktopHost() && Reflect.get(window, "solirGlass") === true;
}

export function listenHost<T>(name: string, callback: (detail: T) => void) {
  const listener = (event: Event) => {
    if (event instanceof CustomEvent) callback(event.detail);
  };
  window.addEventListener("solir:" + name, listener);
  return () => window.removeEventListener("solir:" + name, listener);
}

export function getWindowClose(): WindowCloseBridge | undefined {
  const tauri = getTauriInternals();
  if (!tauri) return;
  return {
    reportUnsavedFiles(dirty) {
      void tauri.invoke("report_dirty", { dirty });
    },
    onCloseRequest(handler) {
      return listenHost<WindowCloseRequest & { id: number }>("close-request", (request) => {
        handler(request, (approved) => {
          void tauri.invoke("answer_close", { id: request.id, approved });
        });
      });
    },
  };
}

function desktopActions(tauri: TauriInternals): DesktopDelightBridge {
  const { invoke } = tauri;
  const binding = new URLSearchParams(window.location.search).get("binding") ?? "";
  return {
    detachTab: (target) => invoke("detach_tab", { target }),
    detachedTarget: () => invoke("detached_target", { binding }),
    detachedBound: (success) => invoke("detached_bound", { binding, success }),
    restoreTab: (tabId) => invoke("restore_tab", { tabId }),
    toggleMiniOverlay: () => invoke("toggle_mini_overlay"),
    submitOverlayPrompt: (prompt) => invoke("submit_overlay_prompt", { prompt }),
    updateTrayStatus(activeRuns, pendingApprovals, recentSessions) {
      void invoke("update_tray", {
        activeRuns,
        pendingApprovals,
        recentSessions: recentSessions ?? [],
      });
    },
    captureAppshot: (mode, targetTitle) => invoke("capture_appshot", { mode, targetTitle }),
    getDictationStatus: () => invoke("dictation_status"),
    setDictationDictionary: (entries) => invoke("dictation_dictionary", { entries }),
    transcribeLocalAudio: (textOrWavPath) => invoke("dictation_transcribe", { textOrWavPath }),
    startLiveDictation: (locale) => invoke("dictation_start", { locale }),
    stopLiveDictation: () => invoke("dictation_stop"),
    onDictationEvent: (cb) => listenHost("dictation", cb),
  };
}
