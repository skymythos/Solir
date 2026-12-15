import { describe, expect, it } from "vitest";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryChunk,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeBinaryChunk,
  encodeBinaryFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  PtyKillRequestSchema,
  PtyKillResponseSchema,
  PtyListResponseSchema,
  PtyProfile,
  PtyResizeRequestSchema,
  PtyResizeResponseSchema,
  PtySpawnRequestSchema,
  PtySpawnResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxSettingsSchema,
  SendPromptResponseSchema,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  createObjectGraph,
  parseExternalAppIntent,
  type BrowserSlotBridge,
  type PtyBinaryBridge,
} from "./index";

interface PtyRpcState {
  readonly sessions: Map<
    string,
    {
      sessionId: string;
      projectId: string;
      cwd: string;
      profile: PtyProfile;
      cols: number;
      rows: number;
      running: boolean;
      sandboxAutoAllow: boolean;
      createdAtMs: bigint;
    }
  >;
  readonly sentRawPtyFrames: { readonly sessionId: string; readonly text: string }[];
}

function makeNativeWithPtyLink() {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const state: PtyRpcState = { sessions: new Map(), sentRawPtyFrames: [] };
  let spawnSeq = 0;

  const emitFrame = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const respondOk = (reqId: string, payload: Uint8Array) => {
    emitFrame(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
  };

  const handleRpcReq = (req: ReturnType<typeof decodeProtoFrame<typeof RpcRequestSchema>>) => {
    if (req.op === ClefOp.SESSION_BOOTSTRAP) {
      respondOk(
        req.reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 3n,
            sandbox: create(SandboxSettingsSchema, {
              rootPath: "/tmp/solir-sandbox",
              activeProfileId: "default",
              sandboxAutoAllow: true,
            }),
          })
        )
      );
      return;
    }
    if (req.op === ClefOp.PTY_SPAWN) {
      const spawnReq = fromBinary(PtySpawnRequestSchema, req.payload);
      spawnSeq += 1;
      const sessionId = `pty-${spawnSeq}`;
      const info = {
        sessionId,
        projectId: spawnReq.projectId,
        cwd: spawnReq.cwd || "/workspace",
        profile: spawnReq.profile,
        cols: spawnReq.cols,
        rows: spawnReq.rows,
        running: true,
        sandboxAutoAllow: spawnReq.profile === PtyProfile.SANDBOXED,
        createdAtMs: BigInt(1700000000000 + spawnSeq),
      };
      state.sessions.set(sessionId, info);
      respondOk(
        req.reqId,
        toBinary(PtySpawnResponseSchema, create(PtySpawnResponseSchema, { session: info }))
      );
      return;
    }
    if (req.op === ClefOp.PTY_LIST) {
      respondOk(
        req.reqId,
        toBinary(
          PtyListResponseSchema,
          create(PtyListResponseSchema, { sessions: Array.from(state.sessions.values()) })
        )
      );
      return;
    }
    if (req.op === ClefOp.PTY_RESIZE) {
      const resizeReq = fromBinary(PtyResizeRequestSchema, req.payload);
      const existing = state.sessions.get(resizeReq.sessionId);
      if (!existing) return;
      existing.cols = resizeReq.cols;
      existing.rows = resizeReq.rows;
      respondOk(
        req.reqId,
        toBinary(PtyResizeResponseSchema, create(PtyResizeResponseSchema, { session: existing }))
      );
      return;
    }
    if (req.op === ClefOp.PTY_KILL) {
      const killReq = fromBinary(PtyKillRequestSchema, req.payload);
      const killed = state.sessions.delete(killReq.sessionId);
      respondOk(
        req.reqId,
        toBinary(
          PtyKillResponseSchema,
          create(PtyKillResponseSchema, { sessionId: killReq.sessionId, killed })
        )
      );
      return;
    }
    if (req.op === ClefOp.SESSION_SEND) {
      respondOk(
        req.reqId,
        toBinary(SendPromptResponseSchema, create(SendPromptResponseSchema, { userEventSeq: 1n }))
      );
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.PTY_CHUNK) {
          const chunk = decodeBinaryChunk(f.payload);
          state.sentRawPtyFrames.push({
            sessionId: chunk.id,
            text: new TextDecoder().decode(chunk.bytes),
          });
          continue;
        }
        if (f.kind === FRAME_KIND.RPC_REQ) {
          handleRpcReq(decodeProtoFrame(RpcRequestSchema, f));
        }
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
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
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  return { native, state, emitFrame };
}

function makeCapabilities(supportsLocalPty: boolean): Capabilities {
  return {
    supportsNativeLiquidGlass: supportsLocalPty,
    supportsLocalPty,
    supportsFilePicker: supportsLocalPty,
    supportsP2PDirect: supportsLocalPty,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
}

function handleMockCookieOp(op: unknown) {
  if (op === "listChromeProfiles") {
    return {
      ok: true,
      profiles: [{ id: "Default", name: "Personal", email: "user@example.com" }],
    };
  }
  if (op === "importChromeCookies" || op === "importJsonCookies") {
    return { ok: true, cookieImport: { importedCount: 7, skippedCount: 1, domainsCount: 2 } };
  }
  return null;
}

function buildMockOpenedTab(req: Record<string, unknown>) {
  const tabId = String(req.tabId);
  let mode: "user" | "preview" = "user";
  if (req.mode === "preview") mode = "preview";
  let partition = "persist:solir-browser";
  if (mode === "preview") partition = `solir-preview-${tabId}`;
  return {
    tabId,
    mode,
    url: String(req.url),
    title: String(req.url),
    suspended: false,
    agentActive: false,
    partition,
  };
}

function makeMockBrowserBridge() {
  const requests: Record<string, unknown>[] = [];
  const tabs: ReturnType<typeof buildMockOpenedTab>[] = [];
  let activeTabId: string | null = null;
  const eventListeners = new Set<(event: Record<string, unknown>) => void>();

  const bridge: BrowserSlotBridge = {
    async invoke(req) {
      requests.push(req);
      const cookieRes = handleMockCookieOp(req.op);
      if (cookieRes) return cookieRes;
      if (req.op === "openTab") {
        const entry = buildMockOpenedTab(req);
        tabs.push(entry);
        activeTabId = entry.tabId;
        return { ok: true, tabs: [...tabs], activeTabId };
      }
      if (req.op === "activateTab") {
        activeTabId = String(req.tabId);
        return { ok: true, tabs: [...tabs], activeTabId };
      }
      if (req.op === "closeTab") {
        const idx = tabs.findIndex((t) => t.tabId === req.tabId);
        if (idx >= 0) tabs.splice(idx, 1);
        if (activeTabId === req.tabId) activeTabId = tabs[0]?.tabId ?? null;
        return { ok: true, tabs: [...tabs], activeTabId };
      }
      return { ok: true };
    },
    onEvent(cb) {
      eventListeners.add(cb);
      return () => {
        eventListeners.delete(cb);
      };
    },
  };

  const emitEvent = (ev: Record<string, unknown>) => {
    for (const cb of eventListeners) cb(ev);
  };

  return { bridge, requests, emitEvent };
}

describe("Dual-Lane PTY Controller & 0x31 Binary Routing", () => {
  it("maps sandboxAutoAllow, spawns sandboxed & host_shell PTYs, resizes, routes 0x31 chunks, and kills cleanly", async () => {
    const env = makeNativeWithPtyLink();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(true),
      ptyBridge: null,
      browserBridge: null,
    });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().sandbox?.sandboxAutoAllow).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "pty.spawn",
      profile: "sandboxed",
      cols: 100,
      rows: 30,
    });
    const firstId = graph.getState().activePtySessionId;
    expect(firstId).toBe("pty-1");
    expect(graph.getState().ptySessionsById["pty-1"]?.profile).toBe("sandboxed");
    expect(graph.getState().ptySessionsById["pty-1"]?.sandboxAutoAllow).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "pty.spawn",
      profile: "host_shell",
      cols: 90,
      rows: 25,
    });
    expect(graph.getState().activePtySessionId).toBe("pty-2");
    expect(graph.getState().ptySessionsById["pty-2"]?.profile).toBe("host_shell");
    expect(graph.getState().ptySessionsById["pty-2"]?.sandboxAutoAllow).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "pty.resize",
      sessionId: "pty-1",
      cols: 120,
      rows: 40,
    });
    expect(graph.getState().ptySessionsById["pty-1"]?.cols).toBe(120);
    expect(graph.getState().ptySessionsById["pty-1"]?.rows).toBe(40);

    await graph.dispatcher.dispatch({
      kind: "pty.writeStdin",
      sessionId: "pty-1",
      data: "ls -la\n",
    });
    expect(env.state.sentRawPtyFrames).toEqual([{ sessionId: "pty-1", text: "ls -la\n" }]);

    const inboundPayload = encodeBinaryChunk("pty-1", new TextEncoder().encode("hello-pty\n"));
    env.emitFrame(encodeBinaryFrame(FRAME_KIND.PTY_CHUNK, inboundPayload));

    const received: string[] = [];
    const unsub = graph.subscribePtyChunks("pty-1", (bytes) => {
      received.push(new TextDecoder().decode(bytes));
    });
    expect(received).toEqual(["hello-pty\n"]);
    unsub();

    await graph.dispatcher.dispatch({ kind: "pty.kill", sessionId: "pty-2" });
    expect(graph.getState().ptySessionsById["pty-2"]).toBeUndefined();
    expect(graph.getState().activePtySessionId).toBe("pty-1");

    await graph.dispatcher.dispatch({ kind: "pty.list" });
    expect(Object.keys(graph.getState().ptySessionsById)).toEqual(["pty-1"]);

    graph.dispose();
  });

  it("routes PTY stdin and batched stdout chunks through Electron PtyBinaryBridge when attached", async () => {
    const env = makeNativeWithPtyLink();
    const sentToElectron: { readonly sessionId: string; readonly text: string }[] = [];
    const batchListeners = new Set<
      (chunks: readonly { readonly sessionId: string; readonly bytes: ArrayBuffer }[]) => void
    >();

    const ptyBridge: PtyBinaryBridge = {
      async send(sessionId, bytes) {
        sentToElectron.push({ sessionId, text: new TextDecoder().decode(new Uint8Array(bytes)) });
      },
      onChunkBatch(cb) {
        batchListeners.add(cb);
        return () => {
          batchListeners.delete(cb);
        };
      },
    };

    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(true),
      ptyBridge,
      browserBridge: null,
    });

    await graph.dispatcher.dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    await graph.dispatcher.dispatch({ kind: "pty.writeStdin", sessionId: "pty-1", data: "pwd\n" });
    expect(sentToElectron).toEqual([{ sessionId: "pty-1", text: "pwd\n" }]);
    expect(env.state.sentRawPtyFrames).toEqual([]);

    const received: string[] = [];
    const unsub = graph.subscribePtyChunks("pty-1", (bytes) => {
      received.push(new TextDecoder().decode(bytes));
    });
    for (const cb of batchListeners) {
      cb([
        { sessionId: "pty-1", bytes: toArrayBuffer(new TextEncoder().encode("chunk-a")) },
        { sessionId: "pty-1", bytes: toArrayBuffer(new TextEncoder().encode("chunk-b")) },
      ]);
    }
    expect(received).toEqual(["chunk-a", "chunk-b"]);
    unsub();
    graph.dispose();
  });
});

describe("Browser Slot Controller Coordination & P1 Graceful No-Op", () => {
  it("coordinates partition modes, navigation, bounds, agent banner, and automatic modal hiding", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(true),
      ptyBridge: null,
      browserBridge: mockBrowser.bridge,
    });

    expect(graph.getState().browserAvailable).toBe(true);
    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "browser" });

    await graph.dispatcher.dispatch({
      kind: "browser.openTab",
      url: "example.com",
      mode: "sandbox_preview",
    });
    expect(mockBrowser.requests[0]).toMatchObject({
      op: "openTab",
      url: "https://example.com",
      mode: "preview",
    });
    expect(graph.getState().browserTabs[0]?.mode).toBe("sandbox_preview");
    const tabId = graph.getState().activeBrowserTabId;
    expect(tabId).toBe("btab-1");

    await graph.dispatcher.dispatch({
      kind: "browser.navigate",
      url: "localhost:3000/app",
    });
    expect(mockBrowser.requests.at(-1)).toMatchObject({
      op: "navigate",
      tabId: "btab-1",
      url: "http://localhost:3000/app",
      actor: "user",
    });

    await graph.dispatcher.dispatch({
      kind: "browser.setBounds",
      bounds: { x: 10.4, y: 20.6, width: 420.2, height: 640.8 },
    });
    expect(mockBrowser.requests.at(-1)).toEqual({
      op: "setBounds",
      bounds: { x: 10, y: 21, width: 420, height: 641 },
    });

    mockBrowser.emitEvent({ type: "agentState", tabId: "btab-1", active: true });
    expect(graph.getState().browserAgentActive).toBe(true);

    await graph.dispatcher.dispatch({ kind: "ui.setSpotlight", open: true });
    expect(mockBrowser.requests).toContainEqual({ op: "setModalVisible", visible: true });

    await graph.dispatcher.dispatch({ kind: "ui.setSpotlight", open: false });
    expect(mockBrowser.requests).toContainEqual({ op: "setModalVisible", visible: false });

    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    expect(mockBrowser.requests.at(-1)).toEqual({
      op: "setBounds",
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    });

    graph.dispose();
  });

  it("keeps browser slot displayed in full layout mode when active workspace tab is browser", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(true),
      ptyBridge: null,
      browserBridge: mockBrowser.bridge,
    });

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-browser", kind: "browser", title: "Browser", order: 0 },
      activate: true,
      layoutMode: "full",
    });
    await graph.dispatcher.dispatch({
      kind: "browser.setBounds",
      bounds: { x: 16, y: 80, width: 960, height: 600 },
    });
    expect(mockBrowser.requests.at(-1)).toEqual({
      op: "setBounds",
      bounds: { x: 16, y: 80, width: 960, height: 600 },
    });

    const hideCountBefore = mockBrowser.requests.filter(
      (r) =>
        r.op === "setBounds" &&
        typeof r.bounds === "object" &&
        r.bounds !== null &&
        (r.bounds as { width?: number }).width === 0
    ).length;
    expect(hideCountBefore).toBe(0);

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-diff", kind: "diff", title: "Diff", order: 1 },
      activate: true,
      layoutMode: "full",
    });
    expect(mockBrowser.requests.at(-1)).toEqual({
      op: "setBounds",
      bounds: { x: 0, y: 0, width: 0, height: 0 },
    });

    graph.dispose();
  });

  it("gracefully no-ops browser intents on mobile/non-Electron hosts and parses external intents", async () => {
    const env = makeNativeWithPtyLink();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(false),
      ptyBridge: null,
      browserBridge: null,
    });

    expect(graph.getState().browserAvailable).toBe(false);
    await graph.dispatcher.dispatch({ kind: "browser.openTab", url: "https://example.com" });
    await graph.dispatcher.dispatch({ kind: "browser.navigate", url: "https://example.com" });
    expect(graph.getState().browserTabs).toEqual([]);
    expect(graph.getState().activeBrowserTabId).toBeNull();

    const parsedPty = parseExternalAppIntent({
      kind: "pty.spawn",
      profile: "host_shell",
      cols: 88,
    });
    expect(parsedPty).toMatchObject({ kind: "pty.spawn", profile: "host_shell", cols: 88 });

    const parsedBrowser = parseExternalAppIntent({
      kind: "browser.openTab",
      url: "https://example.com",
      mode: "sandbox_preview",
    });
    expect(parsedBrowser).toMatchObject({
      kind: "browser.openTab",
      url: "https://example.com",
      mode: "sandbox_preview",
    });

    graph.dispose();
  });

  it("queues browser AI annotations, syncs pins, submits batch to chat, and imports Chrome cookies", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(true),
      ptyBridge: null,
      browserBridge: mockBrowser.bridge,
    });

    await graph.dispatcher.dispatch({
      kind: "browser.openTab",
      url: "https://solir.ai",
      mode: "user",
    });
    await graph.dispatcher.dispatch({ kind: "browser.setAnnotationMode", enabled: true });
    expect(graph.getState().browserAnnotationMode).toBe(true);
    expect(mockBrowser.requests).toContainEqual({
      op: "setAnnotationMode",
      tabId: "btab-1",
      enabled: true,
    });

    mockBrowser.emitEvent({
      type: "annotationPicked",
      tabId: "btab-1",
      url: "https://solir.ai",
      selector: "#cta-button",
      tagName: "button",
      textExcerpt: "Get Started",
      rect: { x: 40, y: 120, width: 140, height: 40 },
    });
    mockBrowser.emitEvent({
      type: "annotationPicked",
      tabId: "btab-1",
      url: "https://solir.ai",
      selector: "header > nav",
      tagName: "nav",
      textExcerpt: "Docs Pricing",
      rect: { x: 0, y: 0, width: 800, height: 52 },
    });

    expect(graph.getState().browserAnnotations).toHaveLength(2);
    const firstAnnId = graph.getState().browserAnnotations[0]?.id ?? "";
    const secondAnnId = graph.getState().browserAnnotations[1]?.id ?? "";

    await graph.dispatcher.dispatch({
      kind: "browser.updateAnnotationComment",
      id: firstAnnId,
      comment: "Increase contrast on light paper",
    });
    await graph.dispatcher.dispatch({ kind: "browser.removeAnnotation", id: secondAnnId });
    expect(graph.getState().browserAnnotations).toHaveLength(1);

    await graph.dispatcher.dispatch({ kind: "browser.submitAnnotationsBatch" });
    expect(graph.getState().browserAnnotations).toHaveLength(0);
    expect(graph.getState().browserAnnotationMode).toBe(false);
    const blocks = Object.values(graph.getState().blocksById);
    expect(
      blocks.some(
        (b) => b.content.includes("#cta-button") && b.content.includes("Increase contrast")
      )
    ).toBe(true);

    await graph.dispatcher.dispatch({ kind: "browser.setCookieDialogOpen", open: true });
    expect(graph.getState().browserCookieDialogOpen).toBe(true);
    expect(graph.getState().chromeProfiles).toHaveLength(1);
    expect(mockBrowser.requests).toContainEqual({ op: "setModalVisible", visible: true });

    await graph.dispatcher.dispatch({
      kind: "browser.importChromeCookies",
      profileId: "Default",
      domainFilter: "solir.ai",
    });
    expect(graph.getState().browserCookieDialogOpen).toBe(false);
    expect(mockBrowser.requests).toContainEqual({ op: "setModalVisible", visible: false });
    expect(graph.getState().toastMessage).toContain("Imported 7 cookies");

    await graph.dispatcher.dispatch({ kind: "browser.toggleDevTools" });
    expect(mockBrowser.requests).toContainEqual({ op: "toggleDevTools", tabId: "btab-1" });

    await graph.dispatcher.dispatch({
      kind: "browser.openTab",
      url: "https://preview.example.com",
      mode: "sandbox_preview",
    });
    const devToolsCountBeforePreview = mockBrowser.requests.filter(
      (r) => r.op === "toggleDevTools"
    ).length;
    await graph.dispatcher.dispatch({ kind: "browser.toggleDevTools" });
    expect(mockBrowser.requests.filter((r) => r.op === "toggleDevTools")).toHaveLength(
      devToolsCountBeforePreview
    );

    graph.dispose();
  });
});
