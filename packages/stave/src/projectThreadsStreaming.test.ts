import { describe, expect, it } from "vitest";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectDiffResponseSchema,
  ProjectMemoryResponseSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  TurnEventSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "./index";

function createStreamingTestEnv() {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const storage = new Map<string, string>();
  let diffCallCount = 0;

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };
  const replyOk = (reqId: string, payload: Uint8Array) =>
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));

  const pushDelta = (op: SyncDeltaOp, sessionId: string, seq: bigint, payload: Uint8Array) => {
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq,
        op,
        sessionId,
        payload,
      })
    );
  };

  const replyReplayComplete = (
    frame: (typeof decodeBinaryFramesChunked extends (...args: never[]) => infer R
      ? R
      : never)["frames"][number]
  ) => {
    const hello = decodeProtoFrame(SyncHelloSchema, frame);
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

  const handleRpcReq = (reqId: string, op: number, payload: Uint8Array) => {
    const simpleReplies: Readonly<Record<number, () => Uint8Array>> = {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [
              {
                id: "proj-1",
                name: "Alpha",
                dir: "/tmp/alpha",
                branch: "main",
                isGitRepo: true,
                mainSessionId: "sess-main-1",
              },
            ],
            sessions: [
              { id: "sess-main-1", title: "Alpha", projectId: "proj-1", toolId: "claude" },
              {
                id: "sess-thread-1",
                title: "Thread A",
                projectId: "proj-1",
                parentSessionId: "sess-main-1",
                worktreeMode: "worktree",
                toolId: "claude",
              },
            ],
          })
        ),
      [ClefOp.PROJECT_DIFF]: () => {
        diffCallCount += 1;
        return toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, { projectId: "proj-1", files: [] })
        );
      },
      [ClefOp.PROJECT_LIST_FILES]: () =>
        toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, {})),
      [ClefOp.PROJECT_LIST_THREADS]: () =>
        toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, {})),
      [ClefOp.PROJECT_MEMORY_GET]: () =>
        toBinary(ProjectMemoryResponseSchema, create(ProjectMemoryResponseSchema, {})),
      [ClefOp.PROJECT_ARTIFACTS_LIST]: () =>
        toBinary(
          ListProjectArtifactsResponseSchema,
          create(ListProjectArtifactsResponseSchema, {})
        ),
      [ClefOp.SESSION_LOAD_BLOCKS]: () => {
        const loadReq = fromBinary(LoadSessionBlocksRequestSchema, payload);
        return toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: loadReq.sessionId,
            blocks: [],
            latestSeq: 0n,
            hasMore: false,
          })
        );
      },
    };
    const build = simpleReplies[op];
    if (build) replyOk(reqId, build());
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          replyReplayComplete(f);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        handleRpcReq(req.reqId, req.op, req.payload);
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
  return {
    native,
    capabilities,
    pushDelta,
    getDiffCallCount: () => diffCallCount,
  };
}

describe("Per-Session Streaming & Auto-Refresh in Multi-Thread Mode", () => {
  it("tracks streamingBySession per thread without clobbering main chat isStreaming and refreshes diff on completion", async () => {
    const env = createStreamingTestEnv();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    expect(graph.getState().activeSessionId).toBe("sess-main-1");
    expect(graph.getState().isStreaming).toBe(false);
    const baselineDiffCalls = env.getDiffCallCount();

    // Background thread starts turning while Main Chat is focused.
    env.pushDelta(
      SyncDeltaOp.TURN_STARTED,
      "sess-thread-1",
      1n,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, { sessionId: "sess-thread-1", runId: "r1" })
      )
    );
    expect(graph.getState().streamingBySession["sess-thread-1"]).toBe(true);
    expect(graph.getState().isStreaming).toBe(false);

    // Switching to running thread reveals its streaming state; switching back stays idle.
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-thread-1" });
    expect(graph.getState().isStreaming).toBe(true);
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-main-1" });
    expect(graph.getState().isStreaming).toBe(false);

    // Direct ITEM_COMPLETED notice on Main Chat is appended to blockIdsBySession even without ITEM_STARTED.
    env.pushDelta(
      SyncDeltaOp.ITEM_COMPLETED,
      "sess-main-1",
      2n,
      toBinary(
        StreamBlockSchema,
        create(StreamBlockSchema, {
          id: "blk-notice-1",
          sessionId: "sess-main-1",
          role: PbStreamBlockRole.SYSTEM,
          kind: PbStreamBlockKind.NOTICE,
          content: "Thread A finished",
          streaming: false,
        })
      )
    );
    expect(graph.getState().blockIdsBySession["sess-main-1"]).toContain("blk-notice-1");

    // Completing the background thread clears streamingBySession and triggers workspace refresh.
    const beforeCompleteDiffs = env.getDiffCallCount();
    env.pushDelta(
      SyncDeltaOp.TURN_COMPLETED,
      "sess-thread-1",
      3n,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, { sessionId: "sess-thread-1", runId: "r1" })
      )
    );
    expect(graph.getState().streamingBySession["sess-thread-1"]).toBeUndefined();
    expect(baselineDiffCalls).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(env.getDiffCallCount()).toBeGreaterThan(beforeCompleteDiffs);
    graph.dispose();
  });
});
