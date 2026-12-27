import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  TurnEventSchema,
  StopSessionRequestSchema,
  fromBinary,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptResponseSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "./index";

interface UserReconcileHarness {
  readonly graph: ReturnType<typeof createObjectGraph>;
  readonly emitItemCompleted: (
    block: Parameters<typeof create<typeof StreamBlockSchema>>[1]
  ) => void;
}

function createUserReconcileHarness(
  onRpc: (req: RpcRequest, emit: UserReconcileHarness["emitItemCompleted"]) => Uint8Array | null
): UserReconcileHarness {
  const storageMap = new Map<string, string>();
  const cacheMap = new Map<string, ArrayBuffer>();
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  let deltaSeq = 1n;

  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const emitSyncDelta = (
    op: SyncDeltaOp,
    payload: Uint8Array,
    opts: { readonly sessionId: string; readonly topic: SyncTopic; readonly seq: bigint }
  ) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: opts.topic,
        epoch: 1n,
        seq: opts.seq,
        op,
        sessionId: opts.sessionId,
        payload,
      })
    );
  };

  const emitItemCompleted: UserReconcileHarness["emitItemCompleted"] = (block) => {
    const seq = deltaSeq;
    deltaSeq += 1n;
    emitSyncDelta(
      SyncDeltaOp.ITEM_COMPLETED,
      toBinary(StreamBlockSchema, create(StreamBlockSchema, block)),
      {
        sessionId: block?.sessionId ?? "sess-1",
        topic: SyncTopic.SESSIONS,
        seq,
      }
    );
  };

  const handleFrame = (f: ReturnType<typeof decodeBinaryFramesChunked>["frames"][number]) => {
    if (f.kind === FRAME_KIND.SYNC_HELLO) {
      const hello = decodeProtoFrame(SyncHelloSchema, f);
      for (const cursor of hello.cursors) {
        emitSyncDelta(
          SyncDeltaOp.REPLAY_COMPLETE,
          toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: cursor.topic,
              epoch: 1n,
              lastSeq: cursor.lastSeq,
              replayedCount: 0,
            })
          ),
          { sessionId: "", topic: cursor.topic, seq: cursor.lastSeq }
        );
      }
      return;
    }
    if (f.kind !== FRAME_KIND.RPC_REQ) return;
    const req = decodeProtoFrame(RpcRequestSchema, f);
    let payload: Uint8Array | null = null;
    if (req.op === ClefOp.SESSION_BOOTSTRAP) {
      payload = toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          sessions: [
            {
              id: "sess-1",
              title: "Main",
              toolId: "agy",
              updatedAt: "2026-12-15T00:00:00Z",
            },
          ],
          clis: [
            {
              id: "agy",
              name: "Antigravity",
              cmd: "agy",
              defaultModel: "gemini-4-neon",
              models: ["gemini-4-neon"],
              found: true,
              enabled: true,
            },
          ],
        })
      );
    } else {
      payload = onRpc(req, emitItemCompleted);
    }
    if (payload === null && req.op === ClefOp.SESSION_LOAD_BLOCKS) {
      payload = toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, {
          sessionId: "sess-1",
          blocks: [],
          hasMore: false,
          latestSeq: 0n,
        })
      );
    }
    if (payload === null) return;
    emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId: req.reqId,
        ok: true,
        payload,
      })
    );
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) handleFrame(f);
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get(h) {
        return cacheMap.get(h) ?? null;
      },
      async put(h, b) {
        cacheMap.set(h, b);
      },
      async evict(h) {
        cacheMap.delete(h);
      },
    },
    storage: {
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => {
        storageMap.set(k, v);
      },
      remove: (k) => {
        storageMap.delete(k);
      },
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
        return "22".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "22".repeat(32),
          signatureHex: "cd".repeat(64),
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

  const graph = createObjectGraph({
    native,
    capabilities,
  });
  return { graph, emitItemCompleted };
}

describe("optimistic user block reconciliation", () => {
  it("reconciles server blk-u-run item.completed in place without duplicating user prompts", async () => {
    const harness = createUserReconcileHarness((req, emit) => {
      if (req.op !== ClefOp.SESSION_SEND) return null;
      emit({
        id: "blk-u-run-1",
        sessionId: "sess-1",
        role: PbStreamBlockRole.USER,
        kind: PbStreamBlockKind.TEXT,
        toolId: "agy",
        content: "hello acp",
        streaming: false,
        createdAt: "2026-12-15T02:20:56Z",
        meta: {
          turnId: "run-1",
          checkpointId: "run-1",
          eventSeq: 1n,
          hasGitCheckpoint: true,
          idempotencyKey: "k-turn-1",
          attachments: ["solir://attachments/sess-1/abc"],
        },
      });
      return toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, { runId: "run-1", userEventSeq: 1n })
      );
    });

    await harness.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await harness.graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "hello acp",
      cli: "agy",
      attachments: ["solir://attachments/sess-1/abc"],
      idempotencyKey: "k-turn-1",
    });

    const st = harness.graph.getState();
    expect(st.blockIdsBySession["sess-1"]).toEqual(["blk-u-run-1"]);
    expect(st.blockDescriptorsBySession["sess-1"]?.map((d) => d.id)).toEqual(["blk-u-run-1"]);
    expect(st.blocksById["blk-user-k-turn-1"]).toBeUndefined();
    expect(st.blocksById["blk-u-run-1"]).toMatchObject({
      content: "hello acp",
      meta: {
        checkpointId: "run-1",
        eventSeq: 1,
        hasGitCheckpoint: true,
        attachments: ["solir://attachments/sess-1/abc"],
      },
    });
    expect(st.unreadBySession["sess-1"]).toBeUndefined();

    harness.graph.dispose();
  });

  it("keeps a peer message with the same text and no idempotency key separate", async () => {
    const harness = createUserReconcileHarness((req, emit) => {
      if (req.op !== ClefOp.SESSION_SEND) return null;
      emit({
        id: "from-peer",
        sessionId: "sess-1",
        role: PbStreamBlockRole.USER,
        kind: PbStreamBlockKind.TEXT,
        content: "same text",
      });
      return toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, { runId: "local", userEventSeq: 2n })
      );
    });
    await harness.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await harness.graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      cli: "agy",
      prompt: "same text",
      idempotencyKey: "local",
    });
    expect(harness.graph.getState().blockIdsBySession["sess-1"]).toEqual([
      "blk-user-local",
      "from-peer",
    ]);
    harness.graph.dispose();
  });

  it("reconciles identical consecutive prompts and server-scrubbed content strictly by idempotencyKey", async () => {
    let sendCount = 0;
    const harness = createUserReconcileHarness((req, emit) => {
      if (req.op === ClefOp.SESSION_STOP) {
        const target = fromBinary(StopSessionRequestSchema, req.payload);
        expect(target.expectedRunId).toBe(`run-${sendCount}`);
        return toBinary(
          TurnEventSchema,
          create(TurnEventSchema, {
            sessionId: target.sessionId,
            runId: target.expectedRunId,
            status: "stopped",
          })
        );
      }
      if (req.op !== ClefOp.SESSION_SEND) return null;
      sendCount += 1;
      const runId = `run-${sendCount}`;
      let content = "repeat me";
      let key = `k-rep-${sendCount}`;
      if (sendCount === 3) {
        content = "token is [REDACTED]";
        key = "k-secret-3";
      }
      emit({
        id: `blk-u-${runId}`,
        sessionId: "sess-1",
        role: PbStreamBlockRole.USER,
        kind: PbStreamBlockKind.TEXT,
        toolId: "agy",
        content,
        streaming: false,
        createdAt: "2026-12-15T02:20:56Z",
        meta: {
          turnId: runId,
          checkpointId: runId,
          eventSeq: BigInt(sendCount),
          idempotencyKey: key,
        },
      });
      return toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, {
          runId,
          userEventSeq: BigInt(sendCount),
          run: {
            sessionId: "sess-1",
            toolId: "agy",
            runId,
            status: "accepted",
            acceptedSeq: BigInt(sendCount),
          },
        })
      );
    });

    await harness.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await harness.graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "repeat me",
      cli: "agy",
      idempotencyKey: "k-rep-1",
    });
    await harness.graph.dispatcher.dispatch({ kind: "chat.stop" });
    await harness.graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "repeat me",
      cli: "agy",
      idempotencyKey: "k-rep-2",
    });
    await harness.graph.dispatcher.dispatch({ kind: "chat.stop" });
    await harness.graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "token is plaintext-sample",
      cli: "agy",
      idempotencyKey: "k-secret-3",
    });

    const st = harness.graph.getState();
    expect(st.blockIdsBySession["sess-1"]).toEqual(["blk-u-run-1", "blk-u-run-2", "blk-u-run-3"]);
    expect(st.blocksById["blk-u-run-3"]?.content).toBe("token is [REDACTED]");
    expect(st.blocksById["blk-user-k-rep-1"]).toBeUndefined();
    expect(st.blocksById["blk-user-k-rep-2"]).toBeUndefined();
    expect(st.blocksById["blk-user-k-secret-3"]).toBeUndefined();

    harness.graph.dispose();
  });

  it("reconciles optimistic user blocks during loadBlocks hydration and still appends remote user blocks", async () => {
    const harness = createUserReconcileHarness((req) => {
      if (req.op === ClefOp.SESSION_SEND) {
        return toBinary(
          SendPromptResponseSchema,
          create(SendPromptResponseSchema, { runId: "run-hyd-1", userEventSeq: 1n })
        );
      }
      if (req.op === ClefOp.SESSION_LOAD_BLOCKS) {
        return toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: "sess-1",
            latestSeq: 1n,
            hasMore: false,
            blocks: [
              {
                id: "blk-u-run-hyd-1",
                sessionId: "sess-1",
                role: PbStreamBlockRole.USER,
                kind: PbStreamBlockKind.TEXT,
                toolId: "agy",
                content: "hydrate me",
                createdAt: "2026-12-15T02:20:56Z",
                meta: {
                  turnId: "run-hyd-1",
                  checkpointId: "run-hyd-1",
                  eventSeq: 1n,
                  idempotencyKey: "k-hyd-1",
                  attachments: ["solir://attachments/sess-1/att1"],
                },
              },
            ],
          })
        );
      }
      return null;
    });

    await harness.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await harness.graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "hydrate me",
      cli: "agy",
      attachments: ["solir://attachments/sess-1/att1"],
      idempotencyKey: "k-hyd-1",
    });
    expect(harness.graph.getState().blockIdsBySession["sess-1"]).toEqual(["blk-user-k-hyd-1"]);

    await harness.graph.dispatcher.dispatch({
      kind: "session.loadBlocks",
      sessionId: "sess-1",
      force: true,
    });

    await harness.graph.dispatcher.dispatch({
      kind: "session.loadBlocks",
      sessionId: "sess-1",
      force: true,
    });
    const afterHydrate = harness.graph.getState();
    expect(afterHydrate.blockIdsBySession["sess-1"]).toEqual(["blk-u-run-hyd-1"]);
    expect(afterHydrate.blocksById["blk-user-k-hyd-1"]).toBeUndefined();
    expect(afterHydrate.blocksById["blk-u-run-hyd-1"]?.meta?.attachments).toEqual([
      "solir://attachments/sess-1/att1",
    ]);

    harness.emitItemCompleted({
      id: "blk-u-remote-2",
      sessionId: "sess-1",
      role: PbStreamBlockRole.USER,
      kind: PbStreamBlockKind.TEXT,
      toolId: "agy",
      content: "from peer window",
      streaming: false,
      createdAt: "2026-12-15T02:21:00Z",
      meta: {
        turnId: "remote-2",
        eventSeq: 2n,
        idempotencyKey: "k-remote-2",
      },
    });

    expect(harness.graph.getState().blockIdsBySession["sess-1"]).toEqual([
      "blk-u-run-hyd-1",
      "blk-u-remote-2",
    ]);

    harness.graph.dispose();
  });
});
