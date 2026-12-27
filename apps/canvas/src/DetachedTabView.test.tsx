import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ClefOp,
  FRAME_KIND,
  RpcRequestSchema,
  RpcResponseSchema,
  BootstrapResponseSchema,
  ReadFileResponseSchema,
  ReadFileRequestSchema,
  PtyProfile,
  PtyListResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { bindDetachedTarget } from "./bootstrap/bindDetachedTarget";
import { createObjectGraph, selectedFile } from "@solir/stave";
import { StaveProvider } from "@solir/ui-react";
import { attachTauriHostSurface } from "./bootstrap/tauriHostSurface";
import { DetachedTabView } from "./DetachedTabView";
import { resolveSurfaceView } from "./main";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function replyToHost(op: ClefOp, payload: Uint8Array) {
  if (op === ClefOp.SESSION_BOOTSTRAP)
    return toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        daemonEpoch: 1n,
        projects: [{ id: "project", name: "Solir", dir: "/test" }],
        sessions: [
          { id: "session", projectId: "project", title: "One", worktreePath: "/test/one" },
          { id: "two", projectId: "project", title: "Two", worktreePath: "/test/two" },
          { id: "old", projectId: "project", archived: true },
        ],
      })
    );
  if (op === ClefOp.PROJECT_READ_FILE) {
    const req = fromBinary(ReadFileRequestSchema, payload);
    if (req.relPath === "missing.ts")
      return toBinary(
        ReadFileResponseSchema,
        create(ReadFileResponseSchema, { relPath: "other.ts" })
      );
    return toBinary(
      ReadFileResponseSchema,
      create(ReadFileResponseSchema, {
        relPath: req.relPath,
        content: req.sessionId,
        revision: "one",
      })
    );
  }
  if (op === ClefOp.PTY_LIST)
    return toBinary(
      PtyListResponseSchema,
      create(PtyListResponseSchema, {
        sessions: [
          {
            sessionId: "pty",
            projectId: "project",
            cwd: "/test/two",
            profile: PtyProfile.SANDBOXED,
            running: true,
          },
          {
            sessionId: "closed",
            projectId: "project",
            cwd: "/test/two",
            profile: PtyProfile.SANDBOXED,
            running: false,
          },
          {
            sessionId: "other",
            projectId: "project",
            cwd: "/test/one",
            profile: PtyProfile.SANDBOXED,
            running: true,
          },
          { sessionId: "unknown", projectId: "project", cwd: "/test/two", running: true },
          {
            sessionId: "unscoped",
            projectId: "project",
            profile: PtyProfile.SANDBOXED,
            running: true,
          },
          {
            sessionId: "host",
            projectId: "project",
            cwd: "/test/two",
            profile: PtyProfile.HOST_SHELL,
            running: true,
          },
        ],
      })
    );
  return new Uint8Array();
}

function makeCanvasTestGraph(ops: ClefOp[] = [], desktop: NativeModules["desktop"] = {}) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();

  const emit = (ab: ArrayBuffer) => {
    for (const cb of listeners) cb(ab);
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
        ops.push(req.op);
        replyRpc(req.reqId, replyToHost(req.op, req.payload));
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
    desktop,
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

  return createObjectGraph({ native, capabilities, windowId: null });
}

describe("DetachedTabView routing and Tauri detached tab lifecycle", () => {
  const target = {
    sessionId: "two",
    projectId: "project",
    tabId: "ref",
    title: "app.ts",
    kind: "files",
    targetId: "src/app.ts",
  };

  it("binds the requested file in the correct session and rejects foreign or expired references", async () => {
    const ops: ClefOp[] = [];
    const graph = makeCanvasTestGraph(ops);
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(await bindDetachedTarget(graph, null)).toBeUndefined();
    expect(await bindDetachedTarget(graph, { ...target, sessionId: "old" })).toBeUndefined();
    expect(await bindDetachedTarget(graph, { ...target, projectId: "foreign" })).toBeUndefined();
    expect(ops).not.toContain(ClefOp.PROJECT_READ_FILE);
    expect(await bindDetachedTarget(graph, { ...target, targetId: "missing.ts" })).toBeUndefined();
    expect(await bindDetachedTarget(graph, target)).toMatchObject({ id: "ref", kind: "files" });
    expect(selectedFile(graph.getState())).toMatchObject({
      content: "two",
      path: "src/app.ts",
      loading: false,
    });
    expect(ops.filter((op) => op === ClefOp.PROJECT_READ_FILE)).toHaveLength(2);
    graph.dispose();
  });

  it("opens the selected local conversation without claiming a tool tab or saved window state", async ({
    onTestFinished,
  }) => {
    const graph = makeCanvasTestGraph([]);
    onTestFinished(() => graph.dispose());
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const input = { ...target, kind: "conversation", tabId: "thread-two", targetId: undefined };
    expect(await bindDetachedTarget(graph, { ...input, tabId: "thread-one" })).toBeUndefined();
    expect(await bindDetachedTarget(graph, { ...input, targetId: "src/app.ts" })).toBeUndefined();
    const bound = await bindDetachedTarget(graph, input);
    expect(bound).toMatchObject({ kind: "conversation", sessionId: "two" });
    expect(graph.getState().activeSessionId).toBe("two");
    expect(graph.getState().workspaceTabs.some((tab) => tab.kind === "conversation")).toBe(false);
    expect(resolveSurfaceView("?detached=1", bound)).toEqual(resolveSurfaceView(""));
  });
  it("moves only an existing terminal and leaves the other window on its own selection", async () => {
    const ops: ClefOp[] = [];
    const graph = makeCanvasTestGraph(ops);
    const other = makeCanvasTestGraph(ops);
    await Promise.all(
      [graph, other].map((g) => g.dispatcher.dispatch({ kind: "session.bootstrap" }))
    );
    const terminal = { ...target, kind: "terminal", targetId: "pty" };
    const rejected = ["closed", "absent", "other", "unknown", "unscoped", "host"];
    for (const targetId of rejected) {
      expect(await bindDetachedTarget(graph, { ...terminal, targetId })).toBeUndefined();
      expect(graph.getState().activePtySessionId).toBeNull();
    }
    expect(await bindDetachedTarget(graph, terminal)).toMatchObject({ id: "ref" });
    expect(graph.getState().activePtySessionId).toBe("pty");
    const diff = { ...target, sessionId: "session", kind: "diff", title: "Changes" };
    expect(await bindDetachedTarget(other, diff)).toMatchObject({ kind: "diff" });
    expect(other.getState().workbenchTab).toBe("diff");
    expect(graph.getState().workbenchTab).toBe("terminal");
    expect(ops).not.toContain(ClefOp.PTY_SPAWN);
    expect(ops.filter((op) => op === ClefOp.PTY_LIST)).toHaveLength(rejected.length + 1);
    graph.dispose();
    other.dispose();
  });

  it("renders only host-bound targets and routes overlay=1 to MiniOverlayApp", () => {
    const graph = makeCanvasTestGraph();

    expect(resolveSurfaceView("?detached=1&detachedTabId=forged")).toBeNull();
    const detached = render(
      <StaveProvider graph={graph}>
        {resolveSurfaceView("?detached=1", {
          id: "tab-diff-1",
          kind: "diff",
          title: "Changes",
          order: 0,
        })}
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

  it("asks the host to re-dock without changing another window's state", async () => {
    const restoreTab = vi.fn(async () => true);
    const graph = makeCanvasTestGraph([], { restoreTab });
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
      kind: "window.setTabDetached",
      tabId: "tab-diff-9",
      detached: true,
    });
    expect(graph.getState().detachedTabIds).toContain("tab-diff-9");

    const view = render(
      <StaveProvider graph={graph}>
        <DetachedTabView tab={graph.getState().workspaceTabs[0]!} />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-detached-tab-title").textContent).toBe("Auth Diff Review");
    expect(view.getByTestId("solir-detached-redock-btn").textContent).toBe("Re-dock");

    fireEvent.click(view.getByTestId("solir-detached-redock-btn"));

    await waitFor(() => {
      expect(restoreTab).toHaveBeenCalledWith("tab-diff-9");
      expect(graph.getState().detachedTabIds).toContain("tab-diff-9");
    });

    graph.dispose();
  });

  it("marks the tab as docked when Tauri emits detachedTabClosed host event", async () => {
    const graph = makeCanvasTestGraph();
    vi.stubGlobal("solirHost", "tauri-2");
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: vi.fn() });
    const detach = attachTauriHostSurface(graph);
    await graph.dispatcher.dispatch({
      kind: "window.setTabDetached",
      tabId: "tab-term-2",
      detached: true,
    });
    expect(graph.getState().detachedTabIds).toContain("tab-term-2");

    window.dispatchEvent(
      new CustomEvent("solir:host-event", {
        detail: { type: "detachedTabClosed", tabId: "tab-term-2" },
      })
    );
    await waitFor(() => {
      expect(graph.getState().detachedTabIds).not.toContain("tab-term-2");
    });

    detach();
    graph.dispose();
  });
});
