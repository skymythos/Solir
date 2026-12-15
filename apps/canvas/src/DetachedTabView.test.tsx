import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  UpsertWorkspaceTabRequestSchema,
  WorkspaceTabsStateSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type PbWorkspaceTab,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "@solir/ui-react";
import { attachElectronHostSurface } from "./bootstrap/electronHostSurface";
import { DetachedTabView } from "./DetachedTabView";
import { resolveSurfaceView } from "./main";

interface TestElectronHostWindow {
  solirHost?: string;
  solirElectron?: {
    desktopDelight?: {
      restoreTab?: (tabId: string) => Promise<boolean>;
    };
  };
  solirElectronBridge?: {
    host: "electron";
    platform: "macos" | "windows" | "linux";
    hasNativeGlass?: boolean;
    link: {
      send(frame: ArrayBuffer): Promise<void>;
      onFrame(cb: (frame: ArrayBuffer) => void): () => void;
      onFrameBatch(cb: (frames: ArrayBuffer[]) => void): () => void;
    };
    native: { invoke(method: string, args?: Record<string, unknown>): Promise<unknown> };
    pty: {
      send(sessionId: string, bytes: ArrayBuffer): Promise<void>;
      onChunk(
        cb: (chunk: { readonly sessionId: string; readonly bytes: ArrayBuffer }) => void
      ): () => void;
      onChunkBatch(
        cb: (chunks: readonly { readonly sessionId: string; readonly bytes: ArrayBuffer }[]) => void
      ): () => void;
    };
    browser: {
      invoke(request: Record<string, unknown>): Promise<unknown>;
      onEvent(cb: (event: Record<string, unknown>) => void): () => void;
    };
    hostEvents: {
      onEvent(cb: (event: Record<string, unknown>) => void): () => void;
      showContextMenu(): Promise<string | null>;
    };
    desktopDelight?: {
      restoreTab?: (tabId: string) => Promise<boolean>;
    };
  };
}

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(() => {
  cleanup();
  const win = window as unknown as TestElectronHostWindow;
  delete win.solirHost;
  delete win.solirElectron;
  delete win.solirElectronBridge;
});

function makeCanvasTestGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const tabs = new Map<string, PbWorkspaceTab>();
  let activeTabId = "";

  const emit = (ab: ArrayBuffer) => {
    for (const cb of listeners) cb(ab);
  };

  const buildUpsertPayload = (payload: Uint8Array): Uint8Array => {
    const parsed = fromBinary(UpsertWorkspaceTabRequestSchema, payload);
    if (parsed.tab) {
      tabs.set(parsed.tab.id, parsed.tab);
      if (parsed.activate || !activeTabId) activeTabId = parsed.tab.id;
    }
    return toBinary(
      WorkspaceTabsStateSchema,
      create(WorkspaceTabsStateSchema, {
        tabs: Array.from(tabs.values()),
        activeTabId,
        layoutMode: parsed.layoutMode || "split",
      })
    );
  };

  const replyRpc = (reqId: string, payload: Uint8Array) => {
    emit(
      toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
      )
    );
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.WORKSPACE_TAB_UPSERT) {
          replyRpc(req.reqId, buildUpsertPayload(req.payload));
          continue;
        }
        replyRpc(req.reqId, new Uint8Array());
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString() {}, remove() {} },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return createObjectGraph({ native, capabilities });
}

describe("DetachedTabView routing and Electron detached tab lifecycle", () => {
  it("routes detachedTabId query param to DetachedTabView and overlay=1 to MiniOverlayApp", () => {
    const graph = makeCanvasTestGraph();

    const detached = render(
      <StaveProvider graph={graph}>
        {resolveSurfaceView("?detachedTabId=tab-diff-1&detachedKind=diff")}
      </StaveProvider>
    );
    expect(detached.getByTestId("solir-detached-tab-view").getAttribute("data-tab-id")).toBe(
      "tab-diff-1"
    );
    expect(detached.getByTestId("solir-detached-tab-view").getAttribute("data-tab-kind")).toBe(
      "diff"
    );
    expect(detached.getByTestId("solir-rich-diff-view")).toBeTruthy();
    expect(detached.queryByTestId("solir-mini-overlay")).toBeNull();
    detached.unmount();

    const overlay = render(
      <StaveProvider graph={graph}>{resolveSurfaceView("?overlay=1")}</StaveProvider>
    );
    expect(overlay.getByTestId("solir-mini-overlay")).toBeTruthy();
    expect(overlay.queryByTestId("solir-detached-tab-view")).toBeNull();
    overlay.unmount();

    graph.dispose();
  });

  it("displays matched tab title and re-docks via desktopDelight.restoreTab and window.restoreTab", async () => {
    const graph = makeCanvasTestGraph();
    const restoreTab = vi.fn(async () => true);
    (window as unknown as TestElectronHostWindow).solirElectron = {
      desktopDelight: { restoreTab },
    };

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: "tab-diff-9",
        kind: "diff",
        title: "Auth Diff Review",
        order: 0,
        isPreview: false,
      },
      activate: true,
    });
    await graph.dispatcher.dispatch({
      kind: "window.detachTab",
      tabId: "tab-diff-9",
      tabKind: "diff",
      title: "Auth Diff Review",
    });
    expect(graph.getState().detachedTabIds).toContain("tab-diff-9");

    const view = render(
      <StaveProvider graph={graph}>
        <DetachedTabView tabId="tab-diff-9" kind="diff" />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-detached-tab-title").textContent).toBe("Auth Diff Review");
    expect(view.getByTestId("solir-detached-redock-btn").textContent).toBe("Re-dock");

    fireEvent.click(view.getByTestId("solir-detached-redock-btn"));

    await waitFor(() => {
      expect(restoreTab).toHaveBeenCalledWith("tab-diff-9");
      expect(graph.getState().detachedTabIds).not.toContain("tab-diff-9");
    });

    graph.dispose();
  });

  it("dispatches window.markDetachedClosed when Electron emits detachedTabClosed host event", async () => {
    const graph = makeCanvasTestGraph();
    const hostListeners = new Set<(ev: Record<string, unknown>) => void>();
    const win = window as unknown as TestElectronHostWindow;
    win.solirHost = "electron";
    win.solirElectronBridge = {
      host: "electron",
      platform: "macos",
      link: {
        async send() {},
        onFrame: () => () => {},
        onFrameBatch: () => () => {},
      },
      native: { async invoke() {} },
      pty: {
        async send() {},
        onChunk: () => () => {},
        onChunkBatch: () => () => {},
      },
      browser: {
        async invoke() {
          return { ok: true };
        },
        onEvent: () => () => {},
      },
      hostEvents: {
        onEvent(cb) {
          hostListeners.add(cb);
          return () => {
            hostListeners.delete(cb);
          };
        },
        async showContextMenu() {
          return null;
        },
      },
    };

    const detach = attachElectronHostSurface(graph);
    await graph.dispatcher.dispatch({
      kind: "window.detachTab",
      tabId: "tab-term-2",
      tabKind: "terminal",
      title: "Terminal",
    });
    expect(graph.getState().detachedTabIds).toContain("tab-term-2");

    for (const cb of hostListeners) {
      cb({ type: "detachedTabClosed", tabId: "tab-term-2" });
    }

    await waitFor(() => {
      expect(graph.getState().detachedTabIds).not.toContain("tab-term-2");
    });

    detach();
    graph.dispose();
  });
});
