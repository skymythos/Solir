import { describe, expect, it } from "vite-plus/test";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  CreateSessionRequestSchema,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  ProjectDiffResponseSchema,
  ProjectMemoryResponseSchema,
  ProjectSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph, isSessionCliLocked } from "./index";

function buildTestBootstrapProjects(includeProjectThreads: boolean) {
  if (!includeProjectThreads) return [{ id: "quick", title: "Quick chat", toolId: "claude" }];
  return [
    {
      id: "proj-agy",
      name: "AgyWorkspace",
      dir: "/tmp/agy-ws",
      dirs: ["/tmp/agy-ws"],
      branch: "main",
      coordinatorTool: "agy",
      isGitRepo: true,
      mainSessionId: "sess-main-agy",
    },
  ];
}

function buildTestBootstrapSessions(includeProjectThreads: boolean) {
  if (!includeProjectThreads) return [{ id: "quick", title: "Quick chat", toolId: "claude" }];
  return [
    {
      id: "sess-main-agy",
      title: "AgyWorkspace",
      projectId: "proj-agy",
      worktreeMode: "direct",
      toolId: "agy",
      model: "gemini-4-neon",
      effort: "high",
      eventCount: 2,
      updatedAt: "2026-12-11T00:00:00Z",
    },
    {
      id: "sess-child-codex",
      title: "Codex Worker",
      projectId: "proj-agy",
      parentSessionId: "sess-main-agy",
      worktreeMode: "worktree",
      toolId: "codex",
      model: "o4-mini",
      effort: "low",
      agentCapabilities: {
        currentModel: "o4-mini",
        modelOptions: [
          { model: "o4-mini", effortLevels: ["low", "medium"], defaultEffort: "low" },
          { model: "worker", effortLevels: ["high", "xhigh"], defaultEffort: "high" },
        ],
      },
      latestRun: {
        sessionId: "sess-child-codex",
        runId: "running",
        status: "running",
        toolId: "codex",
        model: "o4-mini",
        effort: "low",
      },
      eventCount: 2,
      updatedAt: "2026-12-11T00:01:00Z",
    },
  ];
}

function buildTestBootstrapPayload(includeProjectThreads: boolean): Uint8Array {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      daemonPublicKeyHex: "aa",
      projects: buildTestBootstrapProjects(includeProjectThreads),
      sessions: buildTestBootstrapSessions(includeProjectThreads),
      clis: [
        {
          id: "claude",
          name: "Claude Code",
          defaultModel: "claude-sonnet-4-6",
          models: ["claude-sonnet-4-6"],
          defaultEffort: "high",
          effortLevels: ["low", "medium", "high"],
          enabled: true,
          found: false,
        },
        {
          id: "gemini",
          name: "Gemini CLI",
          defaultModel: "gemini-2.5-pro",
          models: ["gemini-2.5-pro", "gemini-2.5-flash"],
          defaultEffort: "high",
          effortLevels: ["low", "medium", "high"],
          enabled: true,
          found: true,
        },
        {
          id: "agy",
          name: "Antigravity CLI",
          defaultModel: "gemini-4-neon",
          models: ["gemini-4-neon", "gemini-4-carbon", "gemini-pro-orchestrator-neon"],
          defaultEffort: "high",
          effortLevels: ["low", "medium", "high", "xhigh"],
          modelEffortLevels: {
            "gemini-4-neon": { levels: ["low", "medium", "high", "xhigh"] },
            "gemini-4-carbon": { levels: ["low", "medium", "high"] },
            "gemini-pro-orchestrator-neon": { levels: [] },
          },
          enabled: true,
          found: true,
        },
        {
          id: "codex",
          name: "OpenAI Codex",
          defaultModel: "gpt-5.3-codex",
          models: ["gpt-5.3-codex", "o4-mini"],
          defaultEffort: "high",
          effortLevels: ["low", "medium", "high", "xhigh"],
          modelEffortLevels: {
            "gpt-5.3-codex": { levels: ["low", "medium", "high", "xhigh"] },
            "o4-mini": { levels: ["low", "medium", "high"] },
          },
          enabled: true,
          found: true,
        },
        {
          id: "qwen",
          name: "Qwen Code",
          defaultModel: "",
          models: [],
          defaultEffort: "",
          effortLevels: [],
          enabled: true,
          found: false,
        },
      ],
    })
  );
}

function buildTestCreateSessionPayload(rawPayload: Uint8Array): Uint8Array {
  const createReq = fromBinary(CreateSessionRequestSchema, rawPayload);
  const isChildThread = Boolean(createReq.projectId && createReq.parentSessionId);
  let createdId = "sess-fresh-quick";
  let createdMode = "";
  if (isChildThread) {
    createdId = "sess-child-blank";
    createdMode = "direct";
  }
  return toBinary(
    SessionSchema,
    create(SessionSchema, {
      id: createdId,
      title: createReq.title || "Quick Chat",
      projectId: createReq.projectId,
      parentSessionId: createReq.parentSessionId,
      worktreeMode: createdMode,
      toolId: createReq.toolId || "claude",
      updatedAt: "2026-12-11T00:00:00Z",
    })
  );
}

const STATIC_CLI_TEST_HANDLERS: Readonly<Record<number, () => Uint8Array>> = {
  [ClefOp.PROJECT_CREATE]: () =>
    toBinary(
      ProjectSchema,
      create(ProjectSchema, {
        id: "proj-agy",
        name: "AgyWorkspace",
        dir: "/tmp/agy-ws",
        dirs: ["/tmp/agy-ws"],
        branch: "main",
        coordinatorTool: "agy",
        isGitRepo: true,
      })
    ),
  [ClefOp.PROJECT_DIFF]: () =>
    toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, {})),
  [ClefOp.PROJECT_LIST_FILES]: () =>
    toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, {})),
  [ClefOp.PROJECT_LIST_THREADS]: () =>
    toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, {})),
  [ClefOp.PROJECT_MEMORY_GET]: () =>
    toBinary(ProjectMemoryResponseSchema, create(ProjectMemoryResponseSchema, {})),
  [ClefOp.PROJECT_ARTIFACTS_LIST]: () =>
    toBinary(ListProjectArtifactsResponseSchema, create(ListProjectArtifactsResponseSchema, {})),
};

function resolveCliTestRpcPayload(
  op: number,
  rawPayload: Uint8Array,
  includeThreads: boolean
): Uint8Array | null {
  if (op === ClefOp.SESSION_BOOTSTRAP) {
    return buildTestBootstrapPayload(includeThreads);
  }
  if (op === ClefOp.SESSION_CREATE) {
    return buildTestCreateSessionPayload(rawPayload);
  }
  if (op === ClefOp.SESSION_LOAD_BLOCKS) {
    const loadReq = fromBinary(LoadSessionBlocksRequestSchema, rawPayload);
    return toBinary(
      LoadSessionBlocksResponseSchema,
      create(LoadSessionBlocksResponseSchema, { sessionId: loadReq.sessionId })
    );
  }
  const staticHandler = STATIC_CLI_TEST_HANDLERS[op];
  if (staticHandler) return staticHandler();
  return null;
}

function makeCliEnv(opts?: { readonly includeProjectThreads?: boolean }) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };
  const includeThreads = Boolean(opts?.includeProjectThreads);

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const bytes = new Uint8Array(frame);
      const { frames } = decodeBinaryFramesChunked(bytes);
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        const payload = resolveCliTestRpcPayload(req.op, req.payload, includeThreads);
        if (!payload) continue;
        emitToClient(
          encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
            reqId: req.reqId,
            ok: true,
            payload,
          })
        );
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
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "sig-ok-123",
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return { native, capabilities };
}

describe("Stave CLI selection, effort consistency, & session lock", () => {
  it("starts the first quick draft on a ready runtime and replaces unavailable blank defaults", async ({
    onTestFinished,
  }) => {
    const graph = createObjectGraph(makeCliEnv({ includeProjectThreads: true }));
    onTestFinished(() => graph.dispose());
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    const quick = { kind: "session.create" } as const;
    await dispatch(quick);
    expect(graph.getState()).toMatchObject({
      selectedCli: "agy",
      selectedModel: "gemini-4-neon",
      selectedEffort: "high",
    });
    await dispatch({ kind: "nav.setCli", cli: "qwen" });
    await dispatch({ kind: "session.select", sessionId: "sess-main-agy" });
    await dispatch(quick);
    expect(graph.getState().selectedCli).toBe("agy");
    await dispatch({ kind: "nav.setCli", cli: "codex" });
    await dispatch({ kind: "nav.setModel", model: "o4-mini" });
    await dispatch({ kind: "session.select", sessionId: "sess-main-agy" });
    await dispatch(quick);
    expect(graph.getState()).toMatchObject({ selectedCli: "codex", selectedModel: "o4-mini" });
  });

  it("keeps simultaneous project and side thread choices local and ignores stale panel events", async ({
    onTestFinished,
  }) => {
    const graph = createObjectGraph(makeCliEnv({ includeProjectThreads: true }));
    onTestFinished(() => graph.dispose());
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "project.select", projectId: "proj-agy" });
    const viewKey = graph.getState().sessionViewKey;
    const id = "sess-child-codex";
    const panel = { kind: "project.threads", pane: "threads", id, viewKey } as const;
    await dispatch(panel);
    const child = graph.sideChat?.(id);
    if (!child) throw new Error("Worker panel missing");
    await child.dispatcher.dispatch({ kind: "nav.setModel", model: "worker" });
    await child.dispatcher.dispatch({ kind: "nav.setEffort", effort: "xhigh" });
    await dispatch({ kind: "nav.setModel", model: "gemini-4-carbon" });
    expect(graph.getState()).toMatchObject({
      activeSessionId: "sess-main-agy",
      selectedCli: "agy",
      selectedModel: "gemini-4-carbon",
      selectedEffort: "high",
    });
    await dispatch({ kind: "project.threads", pane: "overview", viewKey });
    await child.dispatcher.dispatch({ kind: "nav.setModel", model: "auto" });
    await dispatch(panel);
    expect(graph.sideChat?.(id)?.getState()).toMatchObject({
      activeSessionId: id,
      selectedCli: "codex",
      selectedModel: "worker",
      selectedEffort: "xhigh",
    });
  });

  it("changes the next worker model and effort together without changing a running turn", async ({
    onTestFinished,
  }) => {
    const graph = createObjectGraph(makeCliEnv({ includeProjectThreads: true }));
    onTestFinished(() => graph.dispose());
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "project.select", projectId: "proj-agy" });
    const worker = { kind: "session.select", sessionId: "sess-child-codex" } as const;
    await dispatch(worker);
    const changes: string[][] = [];
    const unsubscribe = graph.subscribe((state) => {
      changes.push([state.selectedModel, state.selectedEffort]);
    });
    await dispatch({ kind: "nav.setModel", model: "worker" });
    unsubscribe();
    expect(changes).toEqual([["worker", ""]]);
    await dispatch({ kind: "nav.setEffort", effort: "xhigh" });
    await dispatch({ kind: "nav.setModel", model: "gpt-5.3-codex" });
    await dispatch({ kind: "nav.setEffort", effort: "low" });
    expect(graph.getState()).toMatchObject({ selectedModel: "worker", selectedEffort: "xhigh" });
    await dispatch({ kind: "session.select", sessionId: "sess-main-agy" });
    expect(graph.getState()).toMatchObject({
      selectedModel: "gemini-4-neon",
      selectedEffort: "high",
    });
    await dispatch(worker);
    expect(graph.getState()).toMatchObject({
      selectedCli: "codex",
      selectedModel: "worker",
      selectedEffort: "xhigh",
    });
    await dispatch({ kind: "nav.setModel", model: "auto" });
    expect(graph.getState()).toMatchObject({
      selectedCli: "codex",
      selectedModel: "auto",
      selectedEffort: "",
    });
    const active = graph.getState().sessions.find((s) => s.id === worker.sessionId);
    expect(active?.latestRun).toMatchObject({ status: "running", model: "o4-mini", effort: "low" });
  });

  it("syncs the project runtime and resets incompatible efforts on model switch", async () => {
    const graph = createObjectGraph(makeCliEnv());
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().selectedCli).toBe("claude");
    expect(isSessionCliLocked(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "project.create",
      name: "AgyWorkspace",
      dir: "/tmp/agy-ws",
      coordinatorCli: "agy",
    });

    const lockedState = graph.getState();
    expect(lockedState.activeProjectId).toBe("proj-agy");
    expect(lockedState.selectedCli).toBe("agy");
    expect(lockedState.selectedModel).toBe("gemini-4-neon");
    expect(lockedState.selectedEffort).toBe("high");
    expect(isSessionCliLocked(lockedState)).toBe(false);

    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "claude" });
    expect(graph.getState().selectedCli).toBe("claude");
    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "agy" });
    // Choosing xhigh on gemini-4-neon works, then switching to gemini-4-carbon (no xhigh) clears effort
    await graph.dispatcher.dispatch({ kind: "nav.setEffort", effort: "xhigh" });
    expect(graph.getState().selectedEffort).toBe("xhigh");
    await graph.dispatcher.dispatch({ kind: "nav.setModel", model: "gemini-4-carbon" });
    expect(graph.getState().selectedEffort).toBe("");

    // Switching to gemini-pro-orchestrator-neon (empty effort list) clears effort too
    await graph.dispatcher.dispatch({ kind: "nav.setEffort", effort: "high" });
    await graph.dispatcher.dispatch({
      kind: "nav.setModel",
      model: "gemini-pro-orchestrator-neon",
    });
    expect(graph.getState().selectedEffort).toBe("");
    graph.dispose();
  });

  it("resolves auto and allows changing runtime on idle threads and drafts", async () => {
    const graph = createObjectGraph(makeCliEnv());
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    expect(isSessionCliLocked(graph.getState())).toBe(false);
    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "auto" });
    expect(graph.getState().selectedCli).toBe("gemini");
    expect(graph.getState().selectedModel).toBe("gemini-2.5-pro");
    expect(isSessionCliLocked(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "agy" });
    expect(graph.getState().selectedCli).toBe("agy");
    await graph.dispatcher.dispatch({ kind: "session.create", title: "Quick Chat" });
    expect(isSessionCliLocked(graph.getState())).toBe(false);
    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "qwen" });
    expect(graph.getState().selectedCli).toBe("qwen");
    expect(graph.getState().selectedModel).toBe("");
    expect(isSessionCliLocked(graph.getState())).toBe(false);
    graph.dispose();
  });

  it("keeps model and effort local to the coordinator, worker and unsent draft", async () => {
    const graph = createObjectGraph(makeCliEnv({ includeProjectThreads: true }));
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-agy" });

    expect(graph.getState().activeSessionId).toBe("sess-main-agy");
    expect(graph.getState().selectedCli).toBe("agy");
    expect(graph.getState().selectedModel).toBe("gemini-4-neon");
    expect(graph.getState().selectedEffort).toBe("high");
    expect(isSessionCliLocked(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-child-codex" });
    expect(graph.getState().selectedCli).toBe("codex");
    expect(graph.getState().selectedModel).toBe("o4-mini");
    expect(graph.getState().selectedEffort).toBe("low");
    expect(isSessionCliLocked(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "session.create",
      title: "Thread #2",
      projectId: "proj-agy",
      parentSessionId: "sess-main-agy",
      useWorktree: false,
    });
    expect(graph.getState().activeSessionId).toBe("");
    expect(isSessionCliLocked(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "qwen" });
    expect(graph.getState().selectedCli).toBe("qwen");
    expect(isSessionCliLocked(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-main-agy" });
    expect(graph.getState().selectedCli).toBe("agy");
    expect(graph.getState().selectedModel).toBe("gemini-4-neon");
    expect(graph.getState().selectedEffort).toBe("high");
    expect(isSessionCliLocked(graph.getState())).toBe(false);
    graph.dispose();
  });
});
