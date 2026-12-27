import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ItemDeltaSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  MaasStateSchema,
  PbApprovalStatus,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectSchema,
  ProjectDiffResponseSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncSnapshotSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  TurnEventSchema,
  type SyncHello,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, maasSecretKey, MAX_HYDRATED_PASSIVE_SESSIONS } from "./index";

interface SyncTestHarness {
  readonly native: NativeModules;
  readonly capabilities: Capabilities;
  readonly emitFrame: (bytes: Uint8Array) => void;
  readonly sentHellos: SyncHello[];
  readonly loadBlockRequests: string[];
  readonly rpcPayloads: ReadonlyArray<{ readonly op: ClefOp; readonly payload: Uint8Array }>;
  readonly secretOps: string[];
  readonly secretStore: Map<string, string>;
}

function buildBootstrapBytes(options: SyncHarnessOptions = {}): Uint8Array {
  const sessions = (options.bootstrapSessions ?? []).map((s) => ({
    id: s.id,
    title: s.title,
    toolId: "claude",
    pinned: Boolean(s.pinned),
    pendingApproval: Boolean(s.pendingApproval),
    updatedAt: "2026-12-11T00:00:00Z",
  }));
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: options.daemonEpoch ?? 1n,
      daemonPublicKeyHex: "aa",
      sessions,
      topicSeqs: options.topicSeqs ?? {},
      approvals: [
        {
          approvalId: "ap-s2",
          runId: "run-s2",
          sessionId: "s2",
          title: "Approve write",
          action: "write /tmp/file",
          impactScope: "workspace",
          channel: "desktop",
          status: PbApprovalStatus.PENDING,
          createdAt: "2026-12-11T00:00:00Z",
        },
      ],
    })
  );
}

function buildLoadBlocksBytes(sessionId: string): Uint8Array {
  return toBinary(
    LoadSessionBlocksResponseSchema,
    create(LoadSessionBlocksResponseSchema, {
      sessionId,
      blocks: [
        {
          id: `blk-${sessionId}-1`,
          sessionId,
          role: PbStreamBlockRole.ASSISTANT,
          kind: PbStreamBlockKind.TEXT,
          content: `History for ${sessionId}`,
          createdAt: "2026-12-11T00:00:00Z",
        },
      ],
      latestSeq: 1n,
      hasMore: false,
    })
  );
}

interface SyncHarnessOptions {
  readonly bootstrapSessions?: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly pendingApproval?: boolean;
    readonly pinned?: boolean;
  }>;
  readonly topicSeqs?: Readonly<Record<number, bigint>>;
  readonly daemonEpoch?: bigint;
}

function makeSyncHarness(options?: SyncHarnessOptions): SyncTestHarness {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentHellos: SyncHello[] = [];
  const loadBlockRequests: string[] = [];
  const rpcPayloads: Array<{ readonly op: ClefOp; readonly payload: Uint8Array }> = [];
  const secretOps: string[] = [];
  const secretStore = new Map<string, string>();
  const storageMap = new Map<string, string>();

  const emitFrame = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emitFrame(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
  };

  const handleRpcReq = (req: ReturnType<typeof decodeProtoFrame<typeof RpcRequestSchema>>) => {
    rpcPayloads.push({ op: req.op, payload: req.payload });
    if (req.op === ClefOp.SESSION_BOOTSTRAP) {
      replyOk(req.reqId, buildBootstrapBytes(options));
      return;
    }
    if (req.op === ClefOp.SESSION_LOAD_BLOCKS) {
      const loadReq = fromBinary(LoadSessionBlocksRequestSchema, req.payload);
      loadBlockRequests.push(loadReq.sessionId);
      replyOk(req.reqId, buildLoadBlocksBytes(loadReq.sessionId));
      return;
    }
    if (req.op === ClefOp.MAAS_UPSERT_PROVIDER || req.op === ClefOp.MAAS_DELETE_PROVIDER) {
      replyOk(req.reqId, toBinary(MaasStateSchema, create(MaasStateSchema, {})));
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          sentHellos.push(decodeProtoFrame(SyncHelloSchema, f));
          continue;
        }
        if (f.kind === FRAME_KIND.RPC_REQ) {
          handleRpcReq(decodeProtoFrame(RpcRequestSchema, f));
        }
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
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => void storageMap.set(k, v),
      remove: (k) => void storageMap.delete(k),
    },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey(k) {
        return secretStore.has(k);
      },
      async setSecret(k, v) {
        secretOps.push(`set:${k}`);
        secretStore.set(k, v);
      },
      async deleteSecret(k) {
        secretOps.push(`delete:${k}`);
        secretStore.delete(k);
      },
    },
    trust: {
      async publicKey() {
        return "22".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "22".repeat(32),
          signatureHex: "cc".repeat(64),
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
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  return {
    native,
    capabilities,
    emitFrame,
    sentHellos,
    loadBlockRequests,
    rpcPayloads,
    secretOps,
    secretStore,
  };
}

function encodeSessionDelta(
  epoch: bigint,
  seq: bigint,
  sessionId: string,
  title: string
): Uint8Array {
  const payload = toBinary(
    SessionSchema,
    create(SessionSchema, { id: sessionId, title, toolId: "claude" })
  );
  return encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
    topic: SyncTopic.SESSIONS,
    epoch,
    seq,
    op: SyncDeltaOp.SESSION_UPDATED,
    sessionId,
    payload,
  });
}

function encodeReplayComplete(topic: SyncTopic, epoch: bigint, lastSeq: bigint): Uint8Array {
  const payload = toBinary(
    ReplayCompletePayloadSchema,
    create(ReplayCompletePayloadSchema, { topic, epoch, lastSeq, replayedCount: 2 })
  );
  return encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
    topic,
    epoch,
    seq: lastSeq,
    op: SyncDeltaOp.REPLAY_COMPLETE,
    payload,
  });
}

function flushAsync(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Per-Topic Causal Sync, Replay Barrier, Lazy Hydration & MaaS Secret Custody", () => {
  it("buffers live deltas behind replay barrier until REPLAY_COMPLETE and handles gap + epoch advance without dropping post-restart events", async () => {
    const harness = makeSyncHarness({
      daemonEpoch: 1n,
      topicSeqs: { [SyncTopic.SESSIONS]: 5n, [SyncTopic.WORKSPACE]: 2n },
    });
    const graph = createObjectGraph({
      native: harness.native,
      capabilities: harness.capabilities,
    });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().daemonEpoch).toBe(1);
    expect(graph.getState().topicCursors[SyncTopic.SESSIONS]).toEqual({ epoch: 1, seq: 5 });
    expect(graph.getState().replayPendingByTopic[SyncTopic.SESSIONS]).toBe(true);
    expect(harness.sentHellos).toHaveLength(1);
    expect(harness.sentHellos[0]?.cursors.length).toBeGreaterThanOrEqual(7);

    harness.emitFrame(encodeSessionDelta(1n, 8n, "s-live-8", "Live Seq 8"));
    expect(graph.getState().sessions.some((s) => s.id === "s-live-8")).toBe(false);

    harness.emitFrame(encodeSessionDelta(1n, 6n, "s-rep-6", "Replay Seq 6"));
    harness.emitFrame(encodeSessionDelta(1n, 7n, "s-rep-7", "Replay Seq 7"));
    harness.emitFrame(encodeReplayComplete(SyncTopic.SESSIONS, 1n, 7n));

    expect(graph.getState().replayPendingByTopic[SyncTopic.SESSIONS]).toBeUndefined();
    expect(graph.getState().topicCursors[SyncTopic.SESSIONS]).toEqual({ epoch: 1, seq: 8 });
    expect(graph.getState().sessions.some((s) => s.id === "s-rep-6")).toBe(true);
    expect(graph.getState().sessions.some((s) => s.id === "s-rep-7")).toBe(true);
    expect(graph.getState().sessions.some((s) => s.id === "s-live-8")).toBe(true);

    const hellosBeforeGap = harness.sentHellos.length;
    harness.emitFrame(encodeSessionDelta(1n, 10n, "s-gap-10", "Gap Seq 10"));
    await flushAsync();
    expect(harness.sentHellos.length).toBe(hellosBeforeGap + 1);
    expect(harness.sentHellos[harness.sentHellos.length - 1]?.cursors[0]?.lastSeq).toBe(8n);
    expect(graph.getState().sessions.some((s) => s.id === "s-gap-10")).toBe(false);

    harness.emitFrame(encodeSessionDelta(1n, 9n, "s-fill-9", "Fill Seq 9"));
    harness.emitFrame(encodeReplayComplete(SyncTopic.SESSIONS, 1n, 9n));
    expect(graph.getState().sessions.some((s) => s.id === "s-fill-9")).toBe(true);
    expect(graph.getState().sessions.some((s) => s.id === "s-gap-10")).toBe(true);
    expect(graph.getState().topicCursors[SyncTopic.SESSIONS]).toEqual({ epoch: 1, seq: 10 });

    const hellosBeforeRestart = harness.sentHellos.length;
    harness.emitFrame(encodeSessionDelta(2n, 1n, "s-post-restart", "Post Restart Seq 1"));
    await flushAsync();
    expect(harness.sentHellos.length).toBe(hellosBeforeRestart + 1);
    expect(harness.sentHellos[harness.sentHellos.length - 1]?.cursors[0]?.epoch).toBe(1n);

    const snapPayload = toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        daemonEpoch: 2n,
        sessions: [{ id: "s-snap", title: "Restored", toolId: "claude" }],
      })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_SNAPSHOT, SyncSnapshotSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 2n,
        seq: 0n,
        payload: snapPayload,
      })
    );

    expect(graph.getState().daemonEpoch).toBe(2);
    expect(graph.getState().topicCursors[SyncTopic.SESSIONS]).toEqual({ epoch: 2, seq: 1 });
    expect(graph.getState().sessions.some((s) => s.id === "s-snap")).toBe(true);
    expect(graph.getState().sessions.some((s) => s.id === "s-post-restart")).toBe(true);

    graph.applyEnvelope({
      sessionId: "env-s1",
      epoch: 1,
      seq: 5,
      type: "block.delta",
      blockId: "b-env",
      blockKind: "text",
      payload: { content: "Epoch 1" },
      createdAt: "2026-12-11T00:00:00Z",
    });
    graph.applyEnvelope({
      sessionId: "env-s1",
      epoch: 2,
      seq: 1,
      type: "block.delta",
      blockId: "b-env",
      blockKind: "text",
      payload: { content: "Epoch 2 Restart" },
      createdAt: "2026-12-11T00:00:01Z",
    });
    expect(graph.getState().blocksById["b-env"]?.content).toBe("Epoch 2 Restart");
    graph.dispose();
  });

  it("syncs project and diff data without changing the selected panel", async () => {
    const harness = makeSyncHarness({ daemonEpoch: 1n });
    const graph = createObjectGraph({
      native: harness.native,
      capabilities: harness.capabilities,
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    harness.emitFrame(encodeReplayComplete(SyncTopic.DIFFS, 1n, 0n));
    harness.emitFrame(encodeReplayComplete(SyncTopic.WORKSPACE, 1n, 0n));

    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "tasks" });
    const diffPayload = toBinary(
      ProjectDiffResponseSchema,
      create(ProjectDiffResponseSchema, {
        projectId: "proj-1",
        files: [{ path: "src/app.ts", added: 12, deleted: 3, patch: "+line" }],
      })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.DIFFS,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.DIFF_UPDATED,
        payload: diffPayload,
      })
    );

    const project = create(ProjectSchema, { id: "proj-1", name: "Solir", dir: "/repo" });
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.WORKSPACE,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.PROJECT_UPDATED,
        payload: toBinary(ProjectSchema, project),
      })
    );
    expect(graph.getState().projects).toMatchObject([{ id: "proj-1", name: "Solir" }]);
    expect(graph.getState().diffs).toEqual([]);
    expect(graph.getState().activeWorkspaceTabId).toBe("tab-tasks");
    await graph.dispatcher.dispatch({ kind: "session.create", projectId: "proj-1" });
    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "tasks" });
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.DIFFS,
        epoch: 1n,
        seq: 2n,
        op: SyncDeltaOp.DIFF_UPDATED,
        payload: diffPayload,
      })
    );
    expect(graph.getState().diffs).toEqual([
      { path: "src/app.ts", added: 12, deleted: 3, patch: "+line" },
    ]);
    expect(graph.getState().activeWorkspaceTabId).toBe("tab-tasks");
    expect(graph.getState().workspaceTabs).toMatchObject([{ kind: "tasks" }]);
    expect(graph.getState().topicCursors[SyncTopic.WORKSPACE]?.seq).toBe(1);
    graph.dispose();
  });

  it("lazily hydrates unloaded sessions via CLEF_OP_SESSION_LOAD_BLOCKS and enforces active-set + LRU=5 passive eviction while preserving badges", async () => {
    const sessions = ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"].map((id) => ({
      id,
      title: `Session ${id}`,
      pinned: id === "s1",
      pendingApproval: id === "s2",
    }));
    const harness = makeSyncHarness({
      daemonEpoch: 1n,
      bootstrapSessions: sessions,
    });
    const graph = createObjectGraph({
      native: harness.native,
      capabilities: harness.capabilities,
    });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    harness.emitFrame(encodeReplayComplete(SyncTopic.SESSIONS, 1n, 0n));
    expect(Object.keys(graph.getState().loadedSessionIds)).toHaveLength(0);

    for (const id of ["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]) {
      await graph.dispatcher.dispatch({ kind: "session.select", sessionId: id });
      if (id === "s3") {
        const bgBlock = toBinary(
          StreamBlockSchema,
          create(StreamBlockSchema, {
            id: "blk-bg-s2",
            sessionId: "s2",
            role: PbStreamBlockRole.ASSISTANT,
            kind: PbStreamBlockKind.TEXT,
            content: "Background update for s2",
          })
        );
        harness.emitFrame(
          encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
            topic: SyncTopic.SESSIONS,
            epoch: 1n,
            seq: 1n,
            op: SyncDeltaOp.ITEM_STARTED,
            sessionId: "s2",
            payload: bgBlock,
          })
        );
      }
    }

    expect(harness.loadBlockRequests).toEqual(["s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"]);

    const stateAfterEviction = graph.getState();
    expect(stateAfterEviction.loadedSessionIds["s1"]).toBe(true);
    expect(stateAfterEviction.loadedSessionIds["s8"]).toBe(true);
    expect(stateAfterEviction.loadedSessionIds["s2"]).toBeUndefined();
    expect(stateAfterEviction.blockIdsBySession["s2"]).toBeUndefined();
    expect(stateAfterEviction.blocksById["blk-s2-1"]).toBeUndefined();

    const passiveLoaded = Object.keys(stateAfterEviction.loadedSessionIds).filter(
      (id) => id !== "s1" && id !== "s8"
    );
    expect(passiveLoaded).toHaveLength(MAX_HYDRATED_PASSIVE_SESSIONS);

    expect(stateAfterEviction.sessions.find((s) => s.id === "s2")?.pendingApproval).toBe(true);
    expect(stateAfterEviction.unreadBySession["s2"]).toBe(1);
    expect(stateAfterEviction.approvalsById["ap-s2"]?.status).toBe("pending");

    const loadsBeforeHit = harness.loadBlockRequests.length;
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "s6" });
    expect(harness.loadBlockRequests.length).toBe(loadsBeforeHit);

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "s2" });
    expect(harness.loadBlockRequests.length).toBe(loadsBeforeHit + 1);
    expect(graph.getState().blocksById["blk-s2-1"]?.content).toBe("History for s2");
    expect(graph.getState().unreadBySession["s2"]).toBeUndefined();
    graph.dispose();
  });

  it("routes MaaS secrets exclusively via secureStorage and deletes Keychain secret on provider deletion", async () => {
    const harness = makeSyncHarness();
    const graph = createObjectGraph({
      native: harness.native,
      capabilities: harness.capabilities,
    });
    const providerId = "maas-p1";
    const secretVal = "sk-maas-live-secret-123";

    await graph.dispatcher.dispatch({
      kind: "secrets.set",
      key: maasSecretKey(providerId),
      value: secretVal,
    });
    await graph.dispatcher.dispatch({
      kind: "maas.upsertProvider",
      id: providerId,
      name: "ApiGo Prod",
      baseUrl: "https://maas.example.com",
      connectorType: "apigo",
      gatewayKind: "apigo",
      autoSync: true,
    });

    expect(harness.secretOps).toEqual(["set:maas:maas-p1"]);
    expect(harness.secretStore.get("maas:maas-p1")).toBe(secretVal);
    expect(JSON.stringify(graph.getState())).not.toContain(secretVal);

    const upsertRpc = harness.rpcPayloads.find((r) => r.op === ClefOp.MAAS_UPSERT_PROVIDER);
    expect(upsertRpc).toBeDefined();
    expect(new TextDecoder().decode(upsertRpc?.payload)).not.toContain(secretVal);

    await graph.dispatcher.dispatch({
      kind: "maas.deleteProvider",
      providerId,
    });
    expect(harness.secretOps).toEqual(["set:maas:maas-p1", "delete:maas:maas-p1"]);
    expect(harness.secretStore.has("maas:maas-p1")).toBe(false);
    expect(graph.getState().configuredSecrets["maas:maas-p1"]).toBe(false);
    graph.dispose();
  });

  it("delivers SESSIONS turn/block deltas even after DIFF_UPDATED and SESSION_LOAD_BLOCKS set high session seqs", async () => {
    const harness = makeSyncHarness({
      daemonEpoch: 1n,
      bootstrapSessions: [{ id: "s-main", title: "LoopForge" }],
    });
    const graph = createObjectGraph({
      native: harness.native,
      capabilities: harness.capabilities,
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    harness.emitFrame(encodeReplayComplete(SyncTopic.SESSIONS, 1n, 0n));
    harness.emitFrame(encodeReplayComplete(SyncTopic.DIFFS, 1n, 0n));

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "s-main" });
    expect(graph.getState().blocksById["blk-s-main-1"]?.content).toBe("History for s-main");

    const diffPayload = toBinary(
      ProjectDiffResponseSchema,
      create(ProjectDiffResponseSchema, { projectId: "proj-1", files: [] })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.DIFFS,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.DIFF_UPDATED,
        sessionId: "s-main",
        payload: diffPayload,
      })
    );

    const turnStartedPayload = toBinary(
      TurnEventSchema,
      create(TurnEventSchema, { sessionId: "s-main", runId: "run-1" })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.TURN_STARTED,
        sessionId: "s-main",
        payload: turnStartedPayload,
      })
    );
    expect(graph.getState().isStreaming).toBe(true);

    const itemStartedPayload = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-a-run-1",
        sessionId: "s-main",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        toolId: "agy",
        streaming: true,
      })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 2n,
        op: SyncDeltaOp.ITEM_STARTED,
        sessionId: "s-main",
        payload: itemStartedPayload,
      })
    );
    expect(graph.getState().blocksById["blk-a-run-1"]?.streaming).toBe(true);
    expect(graph.getState().blockIdsBySession["s-main"]).toContain("blk-a-run-1");

    const itemDeltaPayload = toBinary(
      ItemDeltaSchema,
      create(ItemDeltaSchema, { sessionId: "s-main", blockId: "blk-a-run-1", delta: "Done." })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 3n,
        op: SyncDeltaOp.ITEM_DELTA,
        sessionId: "s-main",
        payload: itemDeltaPayload,
      })
    );
    expect(graph.getState().blocksById["blk-a-run-1"]?.content).toBe("Done.");

    const itemCompletedPayload = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-a-run-1",
        sessionId: "s-main",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        toolId: "agy",
        content: "Done.",
        streaming: false,
      })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 4n,
        op: SyncDeltaOp.ITEM_COMPLETED,
        sessionId: "s-main",
        payload: itemCompletedPayload,
      })
    );

    const turnCompletedPayload = toBinary(
      TurnEventSchema,
      create(TurnEventSchema, { sessionId: "s-main", runId: "run-1" })
    );
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 5n,
        op: SyncDeltaOp.TURN_COMPLETED,
        sessionId: "s-main",
        payload: turnCompletedPayload,
      })
    );

    expect(graph.getState().isStreaming).toBe(false);
    expect(graph.getState().blocksById["blk-a-run-1"]?.streaming).toBe(false);
    expect(graph.getState().blocksById["blk-a-run-1"]?.content).toBe("Done.");
    expect(graph.getState().topicCursors[SyncTopic.SESSIONS]).toEqual({ epoch: 1, seq: 5 });
    graph.dispose();
  });
});

describe("Window-local panels", () => {
  const options = {
    bootstrapSessions: [
      { id: "A", title: "First" },
      { id: "B", title: "Second" },
    ],
  };

  it("keeps local tabs through snapshots and restores only durable targets in the same window", async () => {
    const harness = makeSyncHarness(options);
    const graph = createObjectGraph(harness);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().workspaceTabs).toEqual([]);
    const sent = harness.rpcPayloads.length;
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    await dispatch({ kind: "workspaceTab.close", tabId: "tab-files" });
    expect(harness.rpcPayloads).toHaveLength(sent);
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "tasks" });
    await dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "preview", title: "Preview", kind: "files", order: 1, isPreview: true },
    });
    harness.emitFrame(
      encodeProtoFrame(FRAME_KIND.SYNC_SNAPSHOT, SyncSnapshotSchema, {
        topic: SyncTopic.WORKSPACE,
        epoch: 1n,
        seq: 23n,
        payload: buildBootstrapBytes(options),
      })
    );
    expect(graph.getState().activeWorkspaceTabId).toBe("preview");
    expect(graph.getState().topicCursors[SyncTopic.WORKSPACE]?.seq).toBe(23);
    await dispatch({ kind: "session.select", sessionId: "B" });
    expect(graph.getState().workspaceTabs).toHaveLength(0);
    expect(graph.getState().closedTabUndoStack).toHaveLength(0);
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    await dispatch({ kind: "session.select", sessionId: "A" });
    expect(graph.getState().activeWorkspaceTabId).toBe("preview");
    expect(graph.getState().closedTabUndoStack).toHaveLength(1);
    const second = createObjectGraph({ ...harness, windowId: "other" });
    await second.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(second.getState().workspaceTabs).toHaveLength(0);
    await second.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "threads" });
    expect(graph.getState().activeWorkspaceTabId).toBe("preview");
    second.dispose();
    graph.dispose();

    const restored = createObjectGraph(harness);
    await restored.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(restored.getState().workspaceTabs.map((t) => t.kind)).toEqual(["tasks"]);
    expect(restored.getState().workbenchTab).toBe("tasks");
    expect(restored.getState().closedTabUndoStack).toHaveLength(0);
    await restored.dispatcher.dispatch({ kind: "session.select", sessionId: "B" });
    expect(restored.getState().workbenchTab).toBe("diff");
    restored.dispose();
  });

  it("preserves split intent on automatic collapse and preserves manual close across widths", async () => {
    const graph = createObjectGraph(makeSyncHarness());
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    await dispatch({ kind: "ui.setViewportClass", viewportClass: "medium" });
    expect(graph.getState().workbenchOpen).toBe(false);
    await dispatch({ kind: "ui.setViewportClass", viewportClass: "wide" });
    expect(graph.getState().workbenchOpen).toBe(true);
    await dispatch({ kind: "ui.toggleWorkbench" });
    await dispatch({ kind: "ui.setViewportClass", viewportClass: "compact" });
    await dispatch({ kind: "ui.setViewportClass", viewportClass: "wide" });
    expect(graph.getState().workbenchOpen).toBe(false);
    expect(graph.getState().workspaceTabs).toHaveLength(1);
    await dispatch({ kind: "ui.toggleWorkbench" });
    await dispatch({ kind: "workspaceTab.close", tabId: "tab-files" });
    expect(graph.getState().workbenchOpen).toBe(false);
    await dispatch({ kind: "workspaceTab.undoClose" });
    expect(graph.getState().workbenchOpen).toBe(true);
    graph.dispose();
  });
});
