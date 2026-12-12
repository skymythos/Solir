import { describe, expect, it } from "vitest";
import {
  BootstrapResponseSchema,
  ClefOp,
  ConnectorPairExchangeRequestSchema,
  ConnectorSnapshotSchema,
  create,
  CreateSessionRequestSchema,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  PbConnectorConnectionState,
  PbExecutionEnvironment,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  SessionSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, isSessionLocationPinned, parseIntentAtBoundary } from "./index";

function makeCaps(): Capabilities {
  return {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
}

function makeConnectorTestNative() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: number[] = [];
  const createReqs: ReturnType<typeof fromBinary<typeof CreateSessionRequestSchema>>[] = [];
  const sendReqs: ReturnType<typeof fromBinary<typeof SendPromptRequestSchema>>[] = [];

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const rpcHandlers: Readonly<Record<number, (reqId: string, payload: Uint8Array) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            sessions: [
              {
                id: "sess-draft",
                title: "Draft",
                executionEnv: PbExecutionEnvironment.LOCAL,
                eventCount: 0,
              },
            ],
          })
        )
      );
    },
    [ClefOp.CONNECTOR_PAIR_EXCHANGE]: (reqId, payload) => {
      const req = fromBinary(ConnectorPairExchangeRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          ConnectorSnapshotSchema,
          create(ConnectorSnapshotSchema, {
            activeClusterId: "cluster-1",
            profiles: [
              {
                clusterId: "cluster-1",
                label: req.label || "Cloud",
                endpointUrl: req.endpointUrl,
                paired: true,
                state: PbConnectorConnectionState.ONLINE,
                workspaceId: "ws-remote",
              },
            ],
          })
        )
      );
    },
    [ClefOp.SESSION_CREATE]: (reqId, payload) => {
      const req = fromBinary(CreateSessionRequestSchema, payload);
      createReqs.push(req);
      replyOk(
        reqId,
        toBinary(
          SessionSchema,
          create(SessionSchema, {
            id: "rchat-draft-1",
            title: "Cloud Draft",
            toolId: "remote",
            executionEnv: req.executionEnv,
            clusterId: req.clusterId,
          })
        )
      );
    },
    [ClefOp.SESSION_SEND]: (reqId, payload) => {
      const req = fromBinary(SendPromptRequestSchema, payload);
      sendReqs.push(req);
      replyOk(
        reqId,
        toBinary(
          SendPromptResponseSchema,
          create(SendPromptResponseSchema, { runId: "rrun-1", userEventSeq: 1n })
        )
      );
    },
  };

  const emitHelloReplayComplete = (payload: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, { payload } as never);
    for (const cursor of hello.cursors) {
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: cursor.topic,
          epoch: 1n,
          seq: 0n,
          op: SyncDeltaOp.REPLAY_COMPLETE,
          payload: toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: cursor.topic,
              epoch: 1n,
              lastSeq: 0n,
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
          emitHelloReplayComplete(f.payload);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        rpcHandlers[req.op]?.(req.reqId, req.payload);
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
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  return { native, sentOps, createReqs, sendReqs, emit };
}

describe("Connector intents, pinning selectors, and remote routing", () => {
  it("validates connector intents and enforces pinning rules after first send", async () => {
    expect(
      parseIntentAtBoundary({ kind: "connector.pair", endpointUrl: "", pairingCode: "abc" }).ok
    ).toBe(false);

    const { native, createReqs, sendReqs, emit } = makeConnectorTestNative();
    const graph = createObjectGraph({ native, capabilities: makeCaps() });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(isSessionLocationPinned(graph.getState())).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "connector.pair",
      endpointUrl: "https://cloud.example.com",
      label: "Staging",
      pairingCode: "lc-1234",
    });
    expect(graph.getState().connector.activeClusterId).toBe("cluster-1");
    expect(graph.getState().composerTargetEnv).toBe("remote");

    await graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-draft",
      prompt: "Run on cloud brain",
      cli: "claude",
      idempotencyKey: "k-rem-1",
    });

    expect(createReqs).toHaveLength(1);
    expect(createReqs[0]?.executionEnv).toBe(PbExecutionEnvironment.REMOTE);
    expect(sendReqs).toHaveLength(1);
    expect(sendReqs[0]?.sessionId).toBe("rchat-draft-1");
    expect(isSessionLocationPinned(graph.getState())).toBe(true);

    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.CONNECTOR,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.CONNECTOR_UPDATED,
        payload: toBinary(
          ConnectorSnapshotSchema,
          create(ConnectorSnapshotSchema, {
            activeClusterId: "cluster-1",
            profiles: [
              {
                clusterId: "cluster-1",
                label: "Staging Updated",
                endpointUrl: "https://cloud.example.com",
                paired: true,
                state: PbConnectorConnectionState.OFFLINE,
              },
            ],
          })
        ),
      })
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(graph.getState().connector.profiles[0]?.state).toBe("offline");
    expect(graph.getState().connector.profiles[0]?.label).toBe("Staging Updated");
    graph.dispose();
  });
});
