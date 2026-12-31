import { describe, expect, it } from "vite-plus/test";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  PrepareHandoffResponseSchema,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  SendPromptRequestSchema,
  CreateSessionRequestSchema,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  ProjectConfigResponseSchema,
  ProjectDiffResponseSchema,
  ProjectMemoryResponseSchema,
  ProjectSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  TurnEventSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { DELTA_REDUCERS } from "./controllers/syncReducers";
import { restoreRuns } from "./clef/runProjection";
import { createObjectGraph } from "./index";
import { projectSettings } from "./testSupport/projectSettings";

function createProjectThreadsTestEnv() {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const storage = new Map<string, string>();
  const requests: { op: number; payload: Uint8Array; idempotencyKey: string }[] = [];

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };
  const replyOk = (reqId: string, payload: Uint8Array) =>
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));

  const handleProjectOp = (reqId: string, op: number) => {
    if (op === ClefOp.PROJECT_CREATE) {
      replyOk(
        reqId,
        toBinary(
          ProjectSchema,
          create(ProjectSchema, {
            id: "proj-1",
            name: "Alpha",
            dir: "/tmp/alpha",
            branch: "main",
            coordinatorTool: "claude",
            isGitRepo: true,
            mainSessionId: "sess-main-1",
          })
        )
      );
      return;
    }
    if (op === ClefOp.SESSION_PREPARE_HANDOFF) {
      replyOk(
        reqId,
        toBinary(
          PrepareHandoffResponseSchema,
          create(PrepareHandoffResponseSchema, {
            context: "Keep the main branch clean. feat.ts",
            revision: "server-rev",
            sourceTool: "claude",
          })
        )
      );
      return;
    }
    if (op === ClefOp.PROJECT_DIFF) {
      replyOk(
        reqId,
        toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: "proj-1",
            files: [{ path: "feat.ts", added: 5, deleted: 1, patch: "+x" }],
          })
        )
      );
      return;
    }
    if (op === ClefOp.PROJECT_LIST_FILES) {
      replyOk(reqId, toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, {})));
      return;
    }
    if (op === ClefOp.PROJECT_LIST_THREADS) {
      replyOk(reqId, toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, {})));
      return;
    }
    if (op === ClefOp.PROJECT_MEMORY_GET) {
      replyOk(
        reqId,
        toBinary(
          ProjectMemoryResponseSchema,
          create(ProjectMemoryResponseSchema, { content: "Keep the main branch clean." })
        )
      );
      return;
    }
    if (op === ClefOp.PROJECT_ARTIFACTS_LIST) {
      replyOk(
        reqId,
        toBinary(ListProjectArtifactsResponseSchema, create(ListProjectArtifactsResponseSchema, {}))
      );
    }
  };

  const handleSessionOp = (reqId: string, op: number, payload: Uint8Array) => {
    if (op === ClefOp.SESSION_BOOTSTRAP) {
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [
              {
                id: "proj-1",
                name: "Alpha",
                dir: "/tmp/alpha",
                mainSessionId: "sess-main-1",
                coordinatorTool: "claude",
                isGitRepo: true,
              },
            ],
            sessions: [
              { id: "sess-quick", title: "Quick Chat", toolId: "claude" },
              { id: "sess-main-1", title: "Coordinator", projectId: "proj-1", toolId: "claude" },
            ],
            clis: [
              { id: "claude", name: "Claude Code", found: true, enabled: true },
              { id: "codex", name: "Codex", found: true, enabled: true },
            ],
          })
        )
      );
      return;
    }
    if (op === ClefOp.SESSION_CREATE) {
      const input = fromBinary(CreateSessionRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          SessionSchema,
          create(SessionSchema, {
            id: "sess-thread-1",
            title: input.title,
            toolId: input.toolId,
            projectId: input.projectId,
          })
        )
      );
      return;
    }
    if (op === ClefOp.SESSION_LOAD_BLOCKS) {
      const r = fromBinary(LoadSessionBlocksRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: r.sessionId,
            blocks: [],
            latestSeq: 0n,
            hasMore: false,
          })
        )
      );
      return;
    }
    if (op === ClefOp.COORDINATION_SETTINGS)
      return replyOk(reqId, projectSettings("proj-1", "policy-1"));
    if (op === ClefOp.PROJECT_CONFIG_GET) {
      const cfg = create(ProjectConfigResponseSchema, {
        projectId: "proj-1",
        found: true,
        namedScripts: [{ name: "verify", command: "make test", contentSha256: "a".repeat(64) }],
      });
      replyOk(reqId, toBinary(ProjectConfigResponseSchema, cfg));
      return;
    }
    if (op === ClefOp.SESSION_SEND) replyOk(reqId, new Uint8Array());
    if (op === ClefOp.GIT_STATUS)
      replyOk(
        reqId,
        toBinary(
          GitStatusResponseSchema,
          create(GitStatusResponseSchema, {
            isGitRepo: true,
            branch: "main",
            headSha: "abc",
            baselineRevision: "rev",
            files: [{ path: "README.md", untracked: true }],
          })
        )
      );
  };

  const replyReplayComplete = (helloPayload: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, {
      kind: FRAME_KIND.SYNC_HELLO,
      payload: helloPayload,
    });
    for (const c of hello.cursors) {
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: c.topic,
          epoch: c.epoch,
          seq: c.lastSeq,
          op: SyncDeltaOp.REPLAY_COMPLETE,
          payload: toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: c.topic,
              epoch: c.epoch,
              lastSeq: c.lastSeq,
              replayedCount: 0,
            })
          ),
        })
      );
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          replyReplayComplete(f.payload);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        requests.push(req);
        handleProjectOp(req.reqId, req.op);
        handleSessionOp(req.reqId, req.op, req.payload);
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
    storage: {
      getString: (k) => storage.get(k) ?? null,
      setString: (k, v) => void storage.set(k, v),
      remove: (k) => void storage.delete(k),
    },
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
          signatureHex: "sig",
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
  function completeWrite() {
    const session = create(SessionSchema, {
      id: "sess-thread-1",
      projectId: "proj-1",
      title: "Refactor",
      worktreePath: "/tmp/worktree-1",
      worktreeMode: "worktree",
      toolId: "claude",
      eventCount: 2,
      agentProfileId: "architect",
    });
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        op: SyncDeltaOp.SESSION_UPDATED,
        sessionId: session.id,
        payload: toBinary(SessionSchema, session),
      })
    );
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        op: SyncDeltaOp.TURN_COMPLETED,
        sessionId: session.id,
      })
    );
  }
  return { native, capabilities, requests, completeWrite };
}

function payloadOf(req?: { payload: Uint8Array }) {
  if (!req) throw new Error("Missing request");
  return req.payload;
}

describe("Project Main Chat & Multi-Thread Worktree Lifecycle", () => {
  it("accepts a rewound head and keeps uncertain sends recoverable after reconnect", () => {
    const graph = createObjectGraph(createProjectThreadsTestEnv());
    let state = graph.getState();
    const sid = "sess-rewind";
    function publish(epoch: bigint, seq: bigint, status = "done") {
      const session = create(SessionSchema, { id: sid, epoch, revision: String(epoch) });
      if (seq)
        session.latestRun = create(TurnEventSchema, {
          sessionId: sid,
          runId: String(seq),
          acceptedSeq: seq,
          status,
        });
      const delta = create(SyncDeltaSchema, {
        op: SyncDeltaOp.SESSION_UPDATED,
        payload: toBinary(SessionSchema, session),
      });
      state = { ...state, ...DELTA_REDUCERS[delta.op]!(state, delta) };
    }
    publish(1n, 10n);
    publish(2n, 3n);
    publish(1n, 10n);
    expect(state.sessions[0]?.latestRun?.acceptedSeq).toBe(3n);
    publish(3n, 0n);
    expect(state.sessions[0]?.latestRun).toBeUndefined();
    const restored = restoreRuns(state.sessions, sid, { [sid]: "lost" });
    expect(restored.isStreaming).toBe(true);
    expect(restored.stopBySession[sid]).toBe("recheck");
    publish(3n, 1n, "running");
    expect(state.streamingBySession[sid]).toBe(true);
    publish(3n, 1n, "unknown");
    expect(state.stopBySession[sid]).toBe("recheck");
    publish(3n, 1n, "stopped");
    expect(state.stopBySession[sid]).toBeUndefined();
    expect(state.streamingBySession[sid]).toBeUndefined();
    graph.dispose();
  });

  it("keeps the project overview and dismissed threads local to each window", async () => {
    const first = createObjectGraph(createProjectThreadsTestEnv());
    const second = createObjectGraph(createProjectThreadsTestEnv());
    for (const graph of [first, second]) {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({
        kind: "project.create",
        name: "Alpha",
        dir: "/tmp/alpha",
        coordinatorCli: "claude",
      });
      await graph.dispatcher.dispatch({ kind: "session.create", projectId: "proj-1" });
      await graph.dispatcher.dispatch({
        kind: "chat.send",
        sessionId: "",
        prompt: "inspect",
        cli: "claude",
        idempotencyKey: "inspect",
      });
      await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-main-1" });
    }
    await first.dispatcher.dispatch({ kind: "ui.dismissThreadTab", sessionId: "sess-thread-1" });
    await first.dispatcher.dispatch({ kind: "nav.openProjectOverview", section: "memory" });
    expect(first.getState().projectOverview).toBe("memory");
    expect(first.getState().closedThreadTabs).toEqual(["sess-thread-1"]);
    expect(second.getState().projectOverview).toBeNull();
    expect(second.getState().closedThreadTabs).toEqual([]);
    await first.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-main-1" });
    expect(first.getState().projectOverview).toBeNull();
    await first.dispatcher.dispatch({ kind: "nav.openProjectOverview", section: "threads" });
    await first.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-thread-1" });
    expect(first.getState().projectOverview).toBeNull();
    expect(first.getState().closedThreadTabs).toEqual([]);
    first.dispose();
    second.dispose();
  });

  it("binds the displayed project check to a single coordinator submission", async () => {
    const env = createProjectThreadsTestEnv();
    const graph = createObjectGraph({
      native: env.native,
      capabilities: { ...env.capabilities, supportsLocalPty: true },
    });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "sess-main-1" });
    await dispatch({ kind: "project.coordinationRefresh", projectId: "proj-1" });
    await dispatch({ kind: "composer.setMode", mode: "coordinate" });
    expect(graph.getState().composerMode).toBe("coordinate");
    await dispatch({ kind: "projectConfig.get", projectId: "proj-1" });
    const script = graph.getState().projectConfig?.namedScripts[0];
    expect(script?.command).toBe("make test");
    await dispatch({
      kind: "chat.send",
      sessionId: "sess-main-1",
      prompt: "Implement search",
      cli: "claude",
      idempotencyKey: "wave",
      verifyScriptSha256: script?.contentSha256,
      coordinationRevision: "policy-1",
    });
    const req = env.requests.find((r) => r.op === ClefOp.SESSION_SEND);
    expect(fromBinary(SendPromptRequestSchema, payloadOf(req))).toMatchObject({
      workspaceMode: "coordinate",
      verifyScriptSha256: "a".repeat(64),
      coordinationRevision: "policy-1",
    });
    graph.dispose();
  });

  it("creates no session until baseline confirmation and binds project, role and selected files to one send", async () => {
    const env = createProjectThreadsTestEnv();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().activeSessionId).toBe("sess-quick");
    expect(graph.getState().activeProjectId).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "project.create",
      name: "Alpha",
      dir: "/tmp/alpha",
      coordinatorCli: "claude",
    });
    expect(graph.getState().activeProjectId).toBe("proj-1");
    expect(graph.getState().activeSessionId).toBe("sess-main-1");

    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.create", projectId: "proj-1" });
    await dispatch({ kind: "composer.setMode", mode: "write" });
    await dispatch({ kind: "composer.setRole", agentProfileId: "architect" });
    await dispatch({ kind: "composer.seedDraft", text: "Update docs" });
    const send = () =>
      dispatch({
        kind: "chat.send",
        sessionId: "",
        cli: "claude",
        prompt: "Update docs",
        idempotencyKey: "write",
      });
    await send();
    const inspect = env.requests.find((r) => r.op === ClefOp.GIT_STATUS);
    expect(fromBinary(GitStatusRequestSchema, payloadOf(inspect))).toMatchObject({
      projectId: "proj-1",
      sessionId: "",
      inspectBaseline: true,
    });
    expect(graph.getState().activeSessionId).toBe("");
    expect(graph.getState().composerReview?.baselineRevision).toBe("rev");
    await dispatch({ kind: "composer.cancelSend", id: graph.getState().composerReview?.id ?? "" });
    expect(graph.getState().composerDraft).toBe("Update docs");
    expect(
      env.requests.filter((r) => r.op === ClefOp.SESSION_CREATE || r.op === ClefOp.SESSION_SEND)
    ).toHaveLength(0);
    await send();
    const id = graph.getState().composerReview?.id ?? "";
    await dispatch({
      kind: "composer.confirmSend",
      id,
      handoff: "",
      baseline: "current",
      untracked: ["README.md"],
    });
    const created = env.requests.filter((r) => r.op === ClefOp.SESSION_CREATE);
    expect(created).toHaveLength(1);
    expect(created[0]?.idempotencyKey).toBeTruthy();
    expect(fromBinary(CreateSessionRequestSchema, payloadOf(created[0]))).toMatchObject({
      projectId: "proj-1",
      useWorktree: false,
      agentProfileId: "architect",
      title: "Update docs",
    });
    const sends = env.requests.filter((r) => r.op === ClefOp.SESSION_SEND);
    expect(sends).toHaveLength(1);
    expect(fromBinary(SendPromptRequestSchema, payloadOf(sends[0]))).toMatchObject({
      sessionId: "sess-thread-1",
      agentProfileId: "architect",
      workspaceMode: "write",
      baselineRevision: "rev",
      baselineMode: "current",
      baselineUntracked: ["README.md"],
    });
    expect(graph.getState().activeSessionId).toBe("sess-thread-1");
    expect(graph.getState().activeProjectId).toBe("proj-1");

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-quick" });
    expect(graph.getState().activeProjectId).toBeNull();
    expect(graph.getState().diffs).toHaveLength(0);

    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-1" });
    expect(graph.getState().activeSessionId).toBe("sess-main-1");

    expect(graph.getState().diffs).toHaveLength(1);
    graph.dispose();
  });

  it("continues on Codex with the same isolated thread, current decisions and no second baseline", async () => {
    const env = createProjectThreadsTestEnv();
    const graph = createObjectGraph(env);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.create", projectId: "proj-1" });
    await dispatch({ kind: "composer.setMode", mode: "write" });
    await dispatch({ kind: "composer.setRole", agentProfileId: "architect" });
    await dispatch({
      kind: "chat.send",
      sessionId: "",
      cli: "claude",
      prompt: "Refactor",
      idempotencyKey: "first",
    });
    await dispatch({
      kind: "composer.confirmSend",
      id: graph.getState().composerReview?.id ?? "",
      handoff: "",
      baseline: "head",
      untracked: [],
    });
    env.completeWrite();
    expect(graph.getState()).toMatchObject({
      isStreaming: false,
      activeSessionId: "sess-thread-1",
      composerMode: "write",
      composerRoleId: "architect",
    });
    await dispatch({ kind: "nav.setCli", cli: "codex" });
    await dispatch({
      kind: "chat.send",
      sessionId: "sess-thread-1",
      cli: "codex",
      prompt: "Check tests",
      idempotencyKey: "next",
    });
    const review = graph.getState().composerReview;
    expect(review?.baseline).toBeNull();
    expect(review?.handoffRevision).toBe("server-rev");
    expect(review?.handoff).toContain("Keep the main branch clean.");
    expect(review?.handoff).toContain("feat.ts");
    if (!review) throw new Error("Missing handoff");
    await dispatch({
      kind: "composer.confirmSend",
      id: review.id,
      handoff: review.handoff,
      baseline: "head",
      untracked: [],
    });
    expect(env.requests.filter((r) => r.op === ClefOp.SESSION_CREATE)).toHaveLength(1);
    expect(env.requests.filter((r) => r.op === ClefOp.GIT_STATUS)).toHaveLength(1);
    const sends = env.requests.filter((r) => r.op === ClefOp.SESSION_SEND);
    expect(sends).toHaveLength(2);
    expect(fromBinary(SendPromptRequestSchema, payloadOf(sends[1]))).toMatchObject({
      sessionId: "sess-thread-1",
      toolId: "codex",
      agentProfileId: "architect",
      workspaceMode: "write",
      handoffConfirmed: true,
      handoffContext: review.handoff,
    });
    graph.dispose();
  });

  it("restores the same project draft after relaunch without creating a thread", async () => {
    const env = createProjectThreadsTestEnv();
    const first = createObjectGraph(env);
    await first.dispatcher.dispatch({ kind: "session.bootstrap" });
    await first.dispatcher.dispatch({
      kind: "project.create",
      name: "Alpha",
      dir: "/tmp/alpha",
      coordinatorCli: "claude",
    });
    await first.dispatcher.dispatch({ kind: "session.create", projectId: "proj-1" });
    await first.dispatcher.dispatch({ kind: "composer.seedDraft", text: "review pending" });
    await first.dispatcher.dispatch({
      kind: "composer.setQuote",
      blockId: "b-1",
      role: "assistant",
      text: "the proposal",
    });
    first.dispose();
    const next = createObjectGraph(env);
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(next.getState()).toMatchObject({
      activeSessionId: "",
      activeProjectId: "proj-1",
      composerDraft: "review pending",
      composerQuote: { blockId: "b-1", role: "assistant", text: "the proposal" },
    });
    expect(env.requests.filter((r) => r.op === ClefOp.SESSION_CREATE)).toHaveLength(0);
    next.dispose();
  });
});
