import { PtyChunkHub } from "./controllers/ptyChunkHub";
import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  TerminalSourcesResponseSchema,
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
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  UploadAttachmentRequestSchema,
  UploadAttachmentResponseSchema,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent, type BrowserSlotBridge } from "./index";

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

function makeNativeWithPtyLink(verified = false) {
  const baseline = verified && { branch: "work", baselineRevision: "base" };
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const state: PtyRpcState = { sessions: new Map(), sentRawPtyFrames: [] };
  const uploaded: ReturnType<typeof fromBinary<typeof UploadAttachmentRequestSchema>>[] = [];
  const prompts: ReturnType<typeof fromBinary<typeof SendPromptRequestSchema>>[] = [];
  const replies = { rejectUpload: false };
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

  const handleSpawn = (req: ReturnType<typeof decodeProtoFrame<typeof RpcRequestSchema>>) => {
    const spawnReq = fromBinary(PtySpawnRequestSchema, req.payload);
    const current = state.sessions.get(spawnReq.replaceSessionId);
    if (current && current.cwd === spawnReq.cwd) {
      const updated = { ...current, hasInput: true };
      state.sessions.set(current.sessionId, updated);
      respondOk(
        req.reqId,
        toBinary(PtySpawnResponseSchema, create(PtySpawnResponseSchema, { session: updated }))
      );
      return;
    }
    spawnSeq += 1;
    const sessionId = `pty-${spawnSeq}`;
    const info = {
      sessionId,
      projectId: spawnReq.projectId,
      ownerSessionId: spawnReq.ownerSessionId,
      sourceKey: spawnReq.sourceKey,
      hasInput: Boolean(spawnReq.replaceSessionId),
      cwd: spawnReq.cwd || "/workspace",
      profile: spawnReq.profile,
      cols: spawnReq.cols,
      rows: spawnReq.rows,
      running: true,
      sandboxAutoAllow: spawnReq.profile === PtyProfile.SANDBOXED,
      createdAtMs: BigInt(1700000000000 + spawnSeq),
    };
    state.sessions.delete(spawnReq.replaceSessionId);
    state.sessions.set(sessionId, info);
    respondOk(
      req.reqId,
      toBinary(PtySpawnResponseSchema, create(PtySpawnResponseSchema, { session: info }))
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
            projects: [{ id: "p", dir: "/workspace", name: "Project" }],
            sessions: [
              {
                id: "thread",
                title: "Worker",
                projectId: "p",
                worktreePath: "/workspace/thread",
                worktreeMode: "worktree",
                ...baseline,
              },
            ],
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
    if (
      [
        ClefOp.PROJECT_LIST_FILES,
        ClefOp.PROJECT_DIFF,
        ClefOp.PROJECT_LIST_THREADS,
        ClefOp.PROJECT_MEMORY_GET,
        ClefOp.PROJECT_ARTIFACTS_LIST,
      ].includes(req.op)
    )
      return respondOk(req.reqId, new Uint8Array());
    if (req.op === ClefOp.TERMINAL_SOURCES) {
      return respondOk(
        req.reqId,
        toBinary(
          TerminalSourcesResponseSchema,
          create(TerminalSourcesResponseSchema, {
            generation: 1n,
            roots: [
              { sessionId: "thread", cwd: "/workspace/thread", name: "Web" },
              { sessionId: "worker", key: "app", cwd: "/copies/api", name: "API" },
            ],
          })
        )
      );
    }
    if (req.op === ClefOp.PTY_SPAWN) {
      handleSpawn(req);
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
    handleChatRpc(req);
  };

  const handleChatRpc = (req: ReturnType<typeof decodeProtoFrame<typeof RpcRequestSchema>>) => {
    if (req.op === ClefOp.SESSION_UPLOAD_ATTACHMENT) {
      const upload = fromBinary(UploadAttachmentRequestSchema, req.payload);
      uploaded.push(upload);
      let path = "solir://attachments/" + upload.sessionId + "/" + upload.filename;
      if (replies.rejectUpload) path = "";
      respondOk(
        req.reqId,
        toBinary(UploadAttachmentResponseSchema, create(UploadAttachmentResponseSchema, { path }))
      );
      return;
    }
    if (req.op === ClefOp.SESSION_SEND) {
      prompts.push(fromBinary(SendPromptRequestSchema, req.payload));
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

  return { native, state, emitFrame, uploaded, prompts, replies };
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
  if (op === "importJsonCookies") {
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
    webKit: true,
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
      if (req.op === "listTabs") return { ok: true, tabs: [...tabs], activeTabId };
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
  it("replaces only a pristine prompt, retains the tab and rejects forged directory keys", async () => {
    const env = makeNativeWithPtyLink(true);
    const graph = createObjectGraph({ native: env.native, capabilities: makeCapabilities(true) });
    const { dispatch } = graph.dispatcher;
    const spawn = { kind: "pty.spawn", profile: "sandboxed" } as const;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch(spawn);
    const tab = graph.getState().activeWorkspaceTabId;
    await dispatch({ kind: "pty.sources", action: "list" });
    for (const intent of [
      { kind: "pty.sources", action: "list" },
      { ...spawn, sourceKey: "app" },
    ])
      expect(() => parseExternalAppIntent(intent)).toThrow();
    await dispatch({ ...spawn, sourceKey: "foreign", replaceSessionId: "pty-1" });
    expect(graph.getState().activePtySessionId).toBe("pty-1");
    await dispatch({ ...spawn, sourceKey: "app", replaceSessionId: "pty-1" });
    expect(graph.getState().activeWorkspaceTabId).toBe(tab);
    expect(graph.getState().activePtySessionId).toBe("pty-2");
    expect(graph.getState().ptySessionsById["pty-2"]).toMatchObject({
      ownerSessionId: "thread",
      sourceKey: "app",
      cwd: "/copies/api",
      hasInput: true,
    });
    await dispatch({ ...spawn, replaceSessionId: "pty-2", sourceKey: "" });
    await dispatch({ kind: "pty.writeStdin", sessionId: "pty-2", data: "pwd" });
    expect(env.state.sentRawPtyFrames).toEqual([{ sessionId: "pty-2", text: "pwd" }]);
    await dispatch(spawn);
    await dispatch({ kind: "pty.writeStdin", sessionId: "pty-3", data: "ls" });
    await dispatch({ ...spawn, replaceSessionId: "pty-3", sourceKey: "app" });
    expect(graph.getState().activePtySessionId).toBe("pty-3");
    graph.dispose();
  });

  it("keeps the terminal when choosing its current directory", async () => {
    const env = makeNativeWithPtyLink(true);
    const graph = createObjectGraph({ native: env.native, capabilities: makeCapabilities(true) });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    const tab = graph.getState().activeWorkspaceTabId;
    await dispatch({ kind: "pty.sources", action: "list" });
    await dispatch({
      kind: "pty.spawn",
      profile: "sandboxed",
      sourceKey: "",
      replaceSessionId: "pty-1",
    });
    expect(graph.getState().activeWorkspaceTabId).toBe(tab);
    expect(graph.getState().activePtySessionId).toBe("pty-1");
    expect(graph.getState().ptySessionsById["pty-1"]?.hasInput).toBe(true);
    await dispatch({ kind: "pty.writeStdin", sessionId: "pty-1", data: "pwd" });
    expect(env.state.sentRawPtyFrames).toEqual([{ sessionId: "pty-1", text: "pwd" }]);
    graph.dispose();
  });

  it("preserves output on EOF, rejects stale resizes and never replays input into an exited shell", async () => {
    const env = makeNativeWithPtyLink();
    const graph = createObjectGraph({ native: env.native, capabilities: makeCapabilities(true) });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    const output = (value: string) =>
      env.emitFrame(
        encodeBinaryFrame(
          FRAME_KIND.PTY_CHUNK,
          encodeBinaryChunk("pty-1", new TextEncoder().encode(value))
        )
      );
    output("done");
    const pending = dispatch({ kind: "pty.resize", sessionId: "pty-1", cols: 95, rows: 36 });
    output("");
    await pending;
    expect(graph.getState().ptySessionsById["pty-1"]?.running).toBe(false);
    await dispatch({ kind: "pty.writeStdin", sessionId: "pty-1", data: "echo stale" });
    await dispatch({ kind: "pty.list" });
    expect(env.state.sentRawPtyFrames).toEqual([]);
    expect(graph.getState().ptySessionsById["pty-1"]?.running).toBe(false);
    const received: string[] = [];
    const read = () =>
      graph.subscribePtyChunks("pty-1", (bytes) => received.push(new TextDecoder().decode(bytes)));
    read()();
    expect(received).toEqual(["done"]);
    graph.clearPtyReplay("pty-1");
    read()();
    expect(received).toEqual(["done"]);
    await dispatch({ kind: "pty.kill", sessionId: "pty-1" });
    expect(graph.getState().activePtySessionId).toBeNull();
    graph.dispose();
  });

  it("maps sandboxAutoAllow, requires isolated sandboxed PTYs, resizes, routes 0x31 chunks, and kills cleanly", async () => {
    const env = makeNativeWithPtyLink();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(true),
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
    expect(graph.getState().activePtySessionId).toBe("pty-1");
    expect(graph.getState().ptySessionsById["pty-1"]).toMatchObject({
      cwd: "/workspace/thread",
      projectId: "p",
    });
    expect(env.state.sessions.size).toBe(1);
    await graph.dispatcher.dispatch({ kind: "pty.spawn", profile: "sandboxed" });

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
});

const jpegCrop =
  "data:image/jpeg;base64," + btoa(String.fromCharCode(255, 216, 255, 224, 255, 217));

async function annotationGraph() {
  const env = makeNativeWithPtyLink();
  const browser = makeMockBrowserBridge();
  const graph = createObjectGraph({
    native: { ...env.native, desktop: { browser: browser.bridge } },
    seedBlocks: { "browser-review": [] },
    capabilities: makeCapabilities(true),
  });
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "browser.openTab", url: "https://solir.ai", mode: "user" });
  await dispatch({ kind: "browser.setAnnotationMode", enabled: true });
  const pick = (thumbnailDataUrl: string) =>
    browser.emitEvent({
      type: "annotationPicked",
      tabId: graph.getState().activeBrowserTabId,
      url: "https://solir.ai",
      selector: "#button",
      tagName: "button",
      rect: { x: 25, y: 55, width: 84, height: 23 },
      thumbnailDataUrl,
    });
  const submit = () => dispatch({ kind: "browser.submitAnnotationsBatch" });
  return { ...env, graph, pick, submit, dispatch, browser };
}

describe("Browser annotation attachments", () => {
  it("previews bounded changes on their own page, cancels to the saved design and protects unsent tabs", async () => {
    const { graph, dispatch, browser, prompts, submit } = await annotationGraph();
    const tabId = graph.getState().activeBrowserTabId!;
    const tab = graph.getState().activeWorkspaceTabId;
    const pick = (index?: number) =>
      browser.emitEvent({
        type: "annotationPicked",
        tabId,
        url: "https://solir.ai",
        selector: "#label",
        tagName: "p",
        basis: { fontSize: "14px", color: "#000000", text: "Today" },
        rect: { x: 5, y: 20, width: 130, height: 27 },
        index,
      });
    pick();
    const current = () => graph.getState().browserAnnotations[0]!;
    const id = current().id;
    const adjust = (style: import("./state/browserStyle").BrowserStyle) =>
      dispatch({ kind: "browser.adjustAnnotation", id, style, adjusting: true });
    await adjust({ marginTop: "23px" });
    expect(current().draftStyle).toBeUndefined();
    const change = { text: "Tomorrow", fontSize: "18px" };
    await adjust(change);
    expect(current().draftStyle).toEqual(change);
    expect(current().style).toBeUndefined();
    expect(browser.requests.at(-1)).toMatchObject({
      op: "syncAnnotationPins",
      tabId,
      pins: [{ index: 1, selector: "#label", style: change }],
    });
    await dispatch({ kind: "browser.updateAnnotationComment", id, comment: "Increase emphasis" });
    pick(1);
    await adjust({ color: "#00aaff" });
    await dispatch({
      kind: "browser.updateAnnotationComment",
      id,
      comment: "Cancel",
      cancel: true,
    });
    expect(current()).toMatchObject({
      style: change,
      editing: false,
      comment: "Increase emphasis",
    });
    expect(current().draftStyle).toBeUndefined();
    await dispatch({ kind: "workspaceTab.close", tabId: tab });
    await dispatch({
      kind: "workspaceTab.closeMany",
      tabIds: [tab],
      viewKey: graph.getState().sessionViewKey,
    });
    await dispatch({ kind: "browser.closeTab", tabId });
    expect(graph.getState().activeBrowserTabId).toBe(tabId);
    expect(browser.requests.some((request) => request.op === "closeTab")).toBe(false);
    await submit();
    const submitted = prompts.map((item) => item.prompt).join("\n");
    expect(submitted).toContain("Tomorrow");
    expect(submitted).not.toContain("00aaff");
    expect(graph.getState().browserAnnotations).toHaveLength(0);
    graph.dispose();
  });

  it("keeps a draft through a native exit request and terminates picking only after discard", async () => {
    const { graph, pick, dispatch, browser } = await annotationGraph();
    const tabId = graph.getState().activeBrowserTabId!;
    pick("");
    const id = graph.getState().browserAnnotations[0]!.id;
    await dispatch({ kind: "browser.updateAnnotationComment", id, comment: "Draft", draft: true });
    browser.emitEvent({ type: "exitPicker", tabId });
    expect(graph.getState().browserAnnotationExit).toBe(true);
    expect(graph.getState().browserAnnotations[0]).toMatchObject({
      draft: "Draft",
      editing: true,
      comment: "",
    });
    await dispatch({ kind: "browser.setAnnotationMode", enabled: true });
    expect(graph.getState().browserAnnotationExit).toBe(false);
    expect(graph.getState().browserAnnotationMode).toBe(true);
    await dispatch({ kind: "browser.updateAnnotationComment", id, comment: "Committed" });
    expect(graph.getState().browserAnnotations[0]?.draft).toBeUndefined();
    await dispatch({ kind: "browser.setAnnotationMode", enabled: false });
    await dispatch({ kind: "browser.clearAnnotations" });
    expect(graph.getState().browserAnnotations).toEqual([]);
    expect(graph.getState().browserAnnotationMode).toBe(false);
    graph.dispose();
  });
  it("allows printing and external opening only on the current user document", async () => {
    const { graph, browser, dispatch } = await annotationGraph();
    const tabId = graph.getState().activeBrowserTabId!;
    const url = graph.getState().browserTabs[0]!.url;
    await dispatch({ kind: "browser.setAnnotationMode", enabled: false });
    const run = (action: "print" | "openExternal", address = url, id = tabId) =>
      dispatch({ kind: "browser.pageAction", tabId: id, command: { action, url: address } });
    for (const action of ["print", "openExternal"] as const) {
      expect(() =>
        parseExternalAppIntent({ kind: "browser.pageAction", tabId, command: { action, url } })
      ).toThrow();
      await run(action);
      await run(action, "https://example.org/stale");
    }
    browser.emitEvent({ type: "documentFailed", tabId });
    expect(graph.getState().toastMessage).toMatch(/Page action failed/);
    browser.emitEvent({ type: "navigation", tabId, url, agentNavigation: true });
    await run("openExternal");
    expect(graph.getState().browserLibrary.history).toHaveLength(0);
    expect(graph.getState().browserTabs[0]?.agentActive).toBe(false);
    browser.emitEvent({ type: "navigation", tabId, url, agentNavigation: false });
    expect(graph.getState().browserLibrary.history).toHaveLength(1);
    await run("print");
    browser.emitEvent({ type: "agentState", tabId, active: true });
    await run("print");
    browser.emitEvent({ type: "agentState", tabId, active: false });
    browser.emitEvent({ type: "navigation", tabId, url, isLoading: true });
    await run("openExternal");
    await dispatch({ kind: "browser.openTab", mode: "sandbox_preview", url });
    const next = graph.getState().activeBrowserTabId!;
    await run("print", url, next);
    await run("openExternal", url, next);
    await run("print");
    expect(
      browser.requests.filter((req) => req.op === "pageAction").map((req) => req.command)
    ).toEqual([
      { action: "print", url },
      { action: "openExternal", url },
      { action: "print", url },
    ]);
    graph.dispose();
  });
  it("applies late page titles only to the matching visit and never reinstates a forgotten address", async () => {
    const { graph, browser, dispatch } = await annotationGraph();
    const tabId = graph.getState().activeBrowserTabId!;
    const url = "https://docs.example.org/guide";
    const title = (href: string, text: string) =>
      browser.emitEvent({ type: "title", tabId, url: href, title: text });
    const visits = () => graph.getState().browserLibrary.history;
    browser.emitEvent({ type: "navigation", tabId, url });
    expect(visits()[0]?.name).toBe("docs.example.org");
    title(url, "Guide");
    title("https://example.org/old", "Previous page");
    expect(visits()).toEqual([{ name: "Guide", url }]);
    expect(graph.getState().browserTabs[0]?.title).toBe("Guide");
    await dispatch({ kind: "browser.library", edit: { action: "forget", url } });
    title(url, "Updated document");
    expect(visits()).toEqual([]);
    expect(graph.getState().browserTabs[0]?.title).toBe("Updated document");
    browser.emitEvent({ type: "navigation", tabId, url, agentNavigation: true });
    title(url, "Controlled page");
    expect(visits()).toEqual([]);
    graph.dispose();
  });

  it("ignores stale find replies, late results after navigation, and commands targeting an inactive tab", async () => {
    const { graph, browser, dispatch } = await annotationGraph();
    const tabId = graph.getState().activeBrowserTabId!;
    const search = (requestId: string) =>
      dispatch({
        kind: "browser.pageAction",
        tabId,
        command: { action: "find", query: "word", sensitive: false, backwards: false, requestId },
      });
    const result = (requestId: string, active = 2, total = 4) =>
      browser.emitEvent({ type: "findResult", tabId, requestId, matched: true, active, total });
    const find = () => graph.getState().browserTabs[0]?.find;
    await search("one");
    await search("two");
    result("one");
    expect(find()).toEqual({ requestId: "two", status: "pending" });
    result("two");
    expect(find()?.status).toBe("found");
    expect(find()?.ordinal).toEqual({ active: 2, total: 4 });
    result("two", 5, 4);
    expect(find()?.ordinal).toBeUndefined();
    result("two", 3.1, 10);
    expect(find()?.ordinal).toBeUndefined();
    browser.emitEvent({ type: "title", tabId, title: "Previous page" });
    browser.emitEvent({
      type: "navigation",
      tabId,
      url: "https://example.org/new?key=private#fragment",
    });
    result("two");
    expect(find()).toBeUndefined();
    expect(graph.getState().browserLibrary.history[0]).toEqual({
      name: "example.org",
      url: "https://example.org/new",
    });
    browser.emitEvent({
      type: "navigation",
      tabId,
      title: "Guide",
      url: "https://example.org/new",
    });
    expect(graph.getState().browserLibrary.history).toEqual([
      { name: "Guide", url: "https://example.org/new" },
    ]);
    await dispatch({
      kind: "browser.openTab",
      mode: "sandbox_preview",
      url: "https://example.org/preview",
    });
    const active = graph.getState().activeBrowserTabId;
    browser.emitEvent({ type: "navigation", tabId: active, url: "https://example.org/preview" });
    expect(graph.getState().browserLibrary.history).toHaveLength(1);
    await search("three");
    expect(browser.requests.filter((req) => req.op === "pageAction")).toHaveLength(2);
    graph.dispose();
  });
  it("moves the native picker with the active browser tab", async () => {
    const { graph, dispatch, browser } = await annotationGraph();
    const first = graph.getState().activeBrowserTabId;
    await dispatch({ kind: "browser.openTab", url: "https://example.com/", mode: "user" });
    const second = graph.getState().activeBrowserTabId;
    expect(second).not.toEqual(first);
    expect(browser.requests).toContainEqual({
      op: "setAnnotationMode",
      tabId: first,
      enabled: false,
    });
    expect(browser.requests).toContainEqual({
      op: "setAnnotationMode",
      tabId: second,
      enabled: true,
    });
    graph.dispose();
  });

  it("uploads only selected JPEG crops once without changing draft attachments", async () => {
    const { graph, pick, submit, dispatch, uploaded, prompts } = await annotationGraph();
    await dispatch({
      kind: "composer.uploadAttachment",
      filename: "private.txt",
      contentBase64: "YQ==",
    });
    const draft = graph.getState().composerAttachments;
    pick(jpegCrop);
    pick(jpegCrop);
    await Promise.all([submit(), submit()]);
    expect(uploaded.map((file) => file.filename)).toEqual(["annotation-1.jpg", "annotation-2.jpg"]);
    expect(uploaded[0]?.content).toEqual(new Uint8Array([255, 216, 255, 224, 255, 217]));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]?.attachments).toEqual([
      "solir://attachments/browser-review/annotation-1.jpg",
      "solir://attachments/browser-review/annotation-2.jpg",
    ]);
    expect(graph.getState().composerAttachments).toBe(draft);
    expect(graph.getState().pendingAttachments.size).toBe(1);
    expect(graph.getState().browserAnnotations).toHaveLength(0);
    graph.dispose();
  });

  it("preserves selections after a rejected upload and supports retry", async () => {
    const { graph, pick, submit, prompts, replies } = await annotationGraph();
    pick(jpegCrop);
    replies.rejectUpload = true;
    await submit();
    expect(prompts).toHaveLength(0);
    expect(graph.getState().toastMessage).toMatch(/not accepted/);
    expect(graph.getState().browserAnnotations).toHaveLength(1);
    replies.rejectUpload = false;
    await submit();
    expect(prompts).toHaveLength(1);
    expect(graph.getState().browserAnnotations).toHaveLength(0);
    graph.dispose();
  });

  it("checks the whole batch before uploading unsupported or excess crops", async () => {
    const { graph, pick, submit, uploaded, prompts, dispatch } = await annotationGraph();
    pick(jpegCrop);
    pick("data:image/png;base64,YQ==");
    await submit();
    expect(graph.getState().toastMessage).toMatch(/Unsupported/);
    await dispatch({ kind: "browser.clearAnnotations" });
    for (let n = 0; n < 6; n++) pick(jpegCrop);
    await submit();
    expect(graph.getState().toastMessage).toMatch(/5 file/);
    expect(graph.getState().browserAnnotations).toHaveLength(6);
    expect(uploaded).toHaveLength(0);
    expect(prompts).toHaveLength(0);
    graph.dispose();
  });

  it("does not send selected crops to another thread during upload", async () => {
    const { graph, pick, submit, uploaded, prompts, dispatch } = await annotationGraph();
    pick(jpegCrop);
    const pending = submit();
    await dispatch({ kind: "session.create" });
    await pending;
    expect(uploaded[0]?.sessionId).toBe("browser-review");
    expect(prompts).toHaveLength(0);
    expect(graph.getState().browserAnnotations).toHaveLength(0);
    expect(graph.getState().toastMessage).toMatch(/changed/);
    graph.dispose();
  });
});

describe("Browser slot controller", () => {
  it("scopes failed loads to their own tab, preserves agent policy and clears them on retry", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      capabilities: makeCapabilities(true),
    });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "browser.openTab", url: "https://solir.ai", mode: "user" });
    const first = graph.getState().activeBrowserTabId!;
    const lookup = () => graph.getState().browserTabs.find((tab) => tab.tabId === first);
    const fail = (url: string) =>
      mockBrowser.emitEvent({ type: "loadFailed", tabId: first, reason: "dns", url, agent: true });
    for (const url of ["file:///hosts", "data:text/html,test", "https://user:test@host.test/"]) {
      fail(url);
      expect(lookup()?.failure).toBeUndefined();
    }
    await dispatch({ kind: "browser.openTab", url: "https://example.org", mode: "user" });
    const next = graph.getState().activeBrowserTabId;
    fail("https://test.example/index.html");
    expect(lookup()?.failure).toMatchObject({ agent: true, host: "test.example", reason: "dns" });
    expect(graph.getState().browserTabs.find((tab) => tab.tabId === next)?.failure).toBeUndefined();
    mockBrowser.emitEvent({ type: "loadStarted", tabId: first });
    expect(lookup()?.failure).toBeUndefined();
    expect(graph.getState().activeBrowserTabId).toBe(next);
    graph.dispose();
  });

  it("preserves bookmarks until the host can read back a save and restores them on re-entry", async () => {
    const env = makeNativeWithPtyLink();
    const values = new Map<string, string>();
    let full = true;
    const storage = {
      getString: (key: string) => values.get(key) ?? null,
      setString(key: string, value: string) {
        if (!full) values.set(key, value);
      },
      remove(key: string) {
        values.delete(key);
      },
    };
    const open = () =>
      createObjectGraph({
        native: { ...env.native, storage },
        capabilities: makeCapabilities(true),
      });
    const graph = open();
    const entry = { id: "book", name: "Home", url: "https://example.org/", parent: "" };
    const save = () =>
      graph.dispatcher.dispatch({ kind: "browser.library", edit: { action: "save", entry } });
    const enable = () =>
      graph.dispatcher.dispatch({ kind: "browser.deviceDefault", enabled: true });
    await save();
    await enable();
    expect(graph.getState().browserLibrary.entries).toEqual([]);
    expect(graph.getState().browserDeviceDefault).toBe(false);
    full = false;
    await save();
    await enable();
    graph.dispose();
    const restored = open();
    expect(restored.getState().browserLibrary.entries).toEqual([entry]);
    expect(restored.getState().browserDeviceDefault).toBe(true);
    restored.dispose();
  });

  it("keeps the page covered until the last menu, window prompt and modal have closed", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      capabilities: makeCapabilities(true),
    });
    const overlay = (visible: boolean, owner?: string) =>
      graph.dispatcher.dispatch({ kind: "browser.setModalVisible", visible, owner });
    await overlay(true, "menu");
    await overlay(true, "menu");
    await overlay(true);
    await overlay(false, "menu");
    await graph.dispatcher.dispatch({ kind: "browser.setCookieDialogOpen", open: true });
    await overlay(false);
    await overlay(false, "menu");
    expect(mockBrowser.requests).toEqual([{ op: "setModalVisible", visible: true }]);
    await graph.dispatcher.dispatch({ kind: "browser.setCookieDialogOpen", open: false });
    expect(mockBrowser.requests).toEqual([
      { op: "setModalVisible", visible: true },
      { op: "setModalVisible", visible: false },
    ]);
    graph.dispose();
  });

  it("keeps the agent policy on the first navigation and opens an isolated profile", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      capabilities: makeCapabilities(true),
    });

    await graph.dispatcher.dispatch({
      kind: "browser.navigate",
      url: "localhost:3000",
      actor: "agent",
      allowedHosts: ["localhost"],
    });
    expect(mockBrowser.requests[0]).toMatchObject({
      op: "openTab",
      actor: "agent",
      mode: "preview",
      allowedHosts: ["localhost"],
    });
    graph.dispose();
  });

  it("coordinates partition modes, navigation, bounds, agent banner, and automatic modal hiding", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      capabilities: makeCapabilities(true),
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
    expect(tabId).toMatch(/^btab-/);

    await graph.dispatcher.dispatch({
      kind: "browser.navigate",
      url: "localhost:3000/app",
    });
    expect(mockBrowser.requests.at(-1)).toMatchObject({
      op: "navigate",
      tabId: graph.getState().activeBrowserTabId,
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

    mockBrowser.emitEvent({
      type: "agentState",
      tabId: graph.getState().activeBrowserTabId,
      active: true,
    });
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
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      capabilities: makeCapabilities(true),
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

  it("gracefully no-ops browser intents on mobile/non-desktop hosts and parses external intents", async () => {
    const env = makeNativeWithPtyLink();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: makeCapabilities(false),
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

  it("queues browser AI annotations, syncs pins, submits batch to chat, and imports JSON cookies", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      seedBlocks: { "browser-review": [] },
      capabilities: makeCapabilities(true),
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
      tabId: graph.getState().activeBrowserTabId,
      enabled: true,
    });

    mockBrowser.emitEvent({
      type: "annotationPicked",
      tabId: graph.getState().activeBrowserTabId,
      url: "https://solir.ai",
      selector: "#cta-button",
      tagName: "button",
      textExcerpt: "Get Started",
      rect: { x: 40, y: 120, width: 140, height: 40 },
    });
    mockBrowser.emitEvent({
      type: "annotationPicked",
      tabId: graph.getState().activeBrowserTabId,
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
    expect(mockBrowser.requests).toContainEqual({ op: "setModalVisible", visible: true });

    await graph.dispatcher.dispatch({
      kind: "browser.importJsonCookies",
      rawPayload: JSON.stringify([{ domain: "solir.ai", name: "theme", value: "dark" }]),
      domainFilter: "solir.ai",
    });
    expect(graph.getState().browserCookieDialogOpen).toBe(false);
    expect(mockBrowser.requests).toContainEqual({ op: "setModalVisible", visible: false });
    expect(graph.getState().toastMessage).toContain("Imported 7 cookies");

    await graph.dispatcher.dispatch({ kind: "browser.toggleDevTools" });
    expect(mockBrowser.requests).toContainEqual({
      op: "toggleDevTools",
      tabId: graph.getState().activeBrowserTabId,
    });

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

describe("Workspace resource identity", () => {
  it("reactivates the exact browser and terminal, and never starts a process to satisfy a stale target", async () => {
    const env = makeNativeWithPtyLink();
    const mockBrowser = makeMockBrowserBridge();
    const graph = createObjectGraph({
      native: { ...env.native, desktop: { browser: mockBrowser.bridge } },
      capabilities: makeCapabilities(true),
    });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "browser.openTab", url: "https://first.example" });
    const first = graph.getState().activeWorkspaceTabId;
    const browser = graph.getState().activeBrowserTabId;
    await dispatch({ kind: "browser.openTab", url: "https://second.example" });
    expect(graph.getState().activeBrowserTabId).not.toBe(browser);
    await dispatch({ kind: "workspaceTab.select", tabId: first });
    await Promise.resolve();
    expect(graph.getState().activeBrowserTabId).toBe(browser);
    expect(mockBrowser.requests).toContainEqual({ op: "activateTab", tabId: browser });
    await dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    const terminal = graph.getState().activeWorkspaceTabId;
    await dispatch({ kind: "pty.spawn", profile: "sandboxed" });
    expect(graph.getState().activePtySessionId).toBe("pty-2");
    await dispatch({ kind: "workspaceTab.select", tabId: terminal });
    expect(graph.getState().activePtySessionId).toBe("pty-1");
    await dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "gone", kind: "terminal", targetId: "missing", title: "Unavailable", order: 0 },
    });
    expect(graph.getState().activePtySessionId).toBe("missing");
    expect(Object.keys(graph.getState().ptySessionsById)).toEqual(["pty-1", "pty-2"]);
    await dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "old", kind: "browser", targetId: "missing", title: "Unavailable", order: 1 },
    });
    expect(mockBrowser.requests.filter((r) => r.op === "openTab")).toHaveLength(2);
    expect(mockBrowser.requests).not.toContainEqual({ op: "activateTab", tabId: "missing" });
    graph.dispose();
  });
});

describe("Terminal replay", () => {
  it("keeps only the latest 64 KiB per terminal while streaming whole chunks", () => {
    const hub = new PtyChunkHub();
    const sent = new Uint8Array(80 * 1024).map((_, i) => i % 251);
    const live: number[] = [];
    hub.subscribe("a", (chunk) => live.push(chunk.length));
    hub.push("a", sent.subarray(0, 13));
    hub.push("b", new Uint8Array([7]));
    hub.push("a", sent);
    hub.push("a", new Uint8Array([42]));
    expect(live).toEqual([13, sent.length, 1]);
    const replay: Uint8Array[] = [];
    hub.subscribe("a", (chunk) => replay.push(chunk));
    const data = new Uint8Array(replay.flatMap((chunk) => Array.from(chunk)));
    expect(data.length).toBe(64 * 1024);
    expect(data.at(-1)).toBe(42);
    const expected = sent.subarray(1 - 64 * 1024);
    expect(expected.every((byte, index) => byte === data[index])).toBe(true);
    hub.clearSession("a");
    hub.subscribe("a", () => {
      throw new Error("stale terminal replay");
    });
    const other: number[] = [];
    hub.subscribe("b", (chunk) => other.push(...chunk));
    expect(other).toEqual([7]);
    hub.dispose();
  });
});
