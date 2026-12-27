import { afterEach, expect, it, vi } from "vite-plus/test";
import { createWebViewDomHelpers } from "./webviewDomHelpers";
import { createTauriNativeModules, getWindowClose } from "./tauriNativeModules";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("keeps Tauri raw buffers and native signing on their dedicated commands", async () => {
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("solirEmitLinkFrame", undefined);
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const invoke = vi.fn(async (command: string) => {
    if (command === "trust_public_key") return "device";
    if (command === "cache_get_raw") return bytes;
    return { exists: true };
  });
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const native = createTauriNativeModules(createWebViewDomHelpers());
  if (!native) throw new Error("Expected Tauri bridge");
  const onClosed = vi.fn();
  const onFrame = vi.fn();
  const unsubscribe = native.link.onFrame(onFrame, onClosed);
  const emit = Reflect.get(window, "solirEmitLinkFrame");
  emit(null);
  unsubscribe();
  emit(null);
  expect(onClosed).toHaveBeenCalledOnce();
  expect(onFrame).not.toHaveBeenCalled();
  expect(await native.trust.publicKey()).toBe("device");
  expect(await native.cache.get("entry")).toBe(bytes);
  await native.cache.put("entry", bytes);
  await native.link.send(bytes);
  expect(await native.secureStorage.hasKey("key")).toBe(true);
  expect(invoke).toHaveBeenCalledWith("cache_put_raw", bytes, {
    headers: { "x-solir-handle": "entry" },
  });
  expect(invoke).toHaveBeenCalledWith("link_send_raw", bytes);
  expect(invoke).toHaveBeenCalledWith("stave_native_invoke", {
    method: "secureStorage.hasKey",
    args: { key: "key" },
  });
});

it("routes close decisions to the requesting window and removes stale responders", () => {
  const invoke = vi.fn();
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const close = getWindowClose();
  expect(close).toBeDefined();
  close?.reportUnsavedFiles(true);
  const unsubscribe = close?.onCloseRequest((request, reply) => {
    expect(request.action).toBe("quit");
    reply(false);
  });
  const event = new CustomEvent("solir:close-request", {
    detail: { id: 28, action: "quit", unsaved: true, activeRuns: 2, activePtys: 1 },
  });
  window.dispatchEvent(event);
  unsubscribe?.();
  window.dispatchEvent(event);
  expect(invoke.mock.calls).toEqual([
    ["report_dirty", { dirty: true }],
    ["answer_close", { id: 28, approved: false }],
  ]);
});

it("maps detached targets, media and live events without giving guest pages a host", async () => {
  const invoke = vi.fn().mockResolvedValue(true);
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  vi.stubGlobal("solirHost", undefined);
  const dom = createWebViewDomHelpers();
  expect(createTauriNativeModules(dom)).toBeNull();
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("solirEmitLinkFrame", undefined);
  const native = createTauriNativeModules(dom);
  if (!native) throw new Error("Tauri bridge missing");
  const desktop = native.desktop;
  const target = { kind: "diff", title: "Changes", sessionId: "thread", tabId: "thread@diff" };
  await desktop.detachTab?.(target);
  await desktop.restoreTab?.(target.tabId);
  await desktop.startLiveDictation?.("en-US");
  expect(invoke.mock.calls).toEqual([
    ["detach_tab", { target }],
    ["restore_tab", { tabId: target.tabId }],
    ["dictation_start", { locale: "en-US" }],
  ]);
  const callback = vi.fn();
  const stop = desktop.onDictationEvent?.(callback);
  const event = new CustomEvent("solir:dictation", { detail: { type: "final", text: "Ready" } });
  window.dispatchEvent(event);
  stop?.();
  window.dispatchEvent(event);
  expect(callback.mock.calls).toEqual([[event.detail]]);
});

it("passes a basename hint and raw bytes to the native save panel and propagates cancellation and app errors", async () => {
  const invoke = vi.fn(async (command: string) => {
    if (command === "save_workspace_copy") return false;
    throw new Error("Viewer unavailable");
  });
  vi.stubGlobal("solirHost", "tauri-2");
  vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
  const desktop = createTauriNativeModules(createWebViewDomHelpers())?.desktop;
  const bytes = new Uint8Array([0, 255, 2, 0]);
  expect(await desktop?.file?.saveCopy?.("é.txt", bytes)).toBe(false);
  expect(invoke).toHaveBeenCalledWith("save_workspace_copy", bytes, {
    headers: { "x-solir-filename": "c3a92e747874" },
  });
  await expect(desktop?.file?.openInHost("/tmp/test", "finder")).rejects.toThrow(
    "Viewer unavailable"
  );
});
