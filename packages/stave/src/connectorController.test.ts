import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  ConnectorMaterialsExportZipRequestSchema,
  ConnectorMaterialsExportZipResponseSchema,
  ConnectorMaterialsPushRequestSchema,
  ConnectorMaterialsPushResponseSchema,
  ConnectorMaterialsScanResponseSchema,
  ConnectorPairExchangeRequestSchema,
  ConnectorSetBrowserModeRequestSchema,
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
            sshHostId: req.sshHostId,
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
    [ClefOp.CONNECTOR_MATERIALS_SCAN]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ConnectorMaterialsScanResponseSchema,
          create(ConnectorMaterialsScanResponseSchema, {
            discoveryGranted: true,
            totalScrubbedKeys: 1,
            items: [
              {
                id: "mat-inst-1",
                kind: "instructions",
                source: "claude",
                scope: "global",
                name: "CLAUDE.md",
                preview: "Keep concise",
                sizeBytes: 24n,
                selectedByDefault: true,
              },
              {
                id: "mat-mcp-1",
                kind: "mcp",
                source: "claude",
                scope: "global",
                name: "linear",
                scrubbedKeys: ["LINEAR_API_KEY"],
                preview: "env: [LINEAR_API_KEY]",
                sizeBytes: 42n,
                selectedByDefault: true,
              },
              {
                id: "mat-sess-1",
                kind: "session",
                source: "claude",
                scope: "project",
                name: "Recent Session",
                preview: "Hello Claude",
                sizeBytes: 120n,
                selectedByDefault: false,
              },
            ],
          })
        )
      );
    },
    [ClefOp.CONNECTOR_MATERIALS_PUSH]: (reqId, payload) => {
      const req = fromBinary(ConnectorMaterialsPushRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          ConnectorMaterialsPushResponseSchema,
          create(ConnectorMaterialsPushResponseSchema, {
            stagingId: "stg-1",
            deviceName: "work-mac",
            itemCount: req.selectedIds.length,
            createdAt: "2026-10-01T10:00:00Z",
            expiresAt: "2026-10-01T11:00:00Z",
            confirmUrl: "https://cloud.example.com/my-ai/import?staged=latest",
          })
        )
      );
    },
    [ClefOp.CONNECTOR_MATERIALS_EXPORT_ZIP]: (reqId, payload) => {
      const req = fromBinary(ConnectorMaterialsExportZipRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          ConnectorMaterialsExportZipResponseSchema,
          create(ConnectorMaterialsExportZipResponseSchema, {
            filePath: req.destinationPath || "/tmp/materials.zip",
            itemCount: req.selectedIds.length,
            sizeBytes: 1024n,
          })
        )
      );
    },
    [ClefOp.CONNECTOR_SET_BROWSER_MODE]: (reqId, payload) => {
      const req = fromBinary(ConnectorSetBrowserModeRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          ConnectorSnapshotSchema,
          create(ConnectorSnapshotSchema, {
            activeClusterId: req.clusterId || "cluster-1",
            profiles: [
              {
                clusterId: req.clusterId || "cluster-1",
                label: "Staging",
                endpointUrl: "https://cloud.example.com",
                paired: true,
                state: PbConnectorConnectionState.ONLINE,
                workspaceId: "ws-remote",
                capabilities: {
                  browserMode: req.mode,
                  desktopVscodeAvailable: true,
                },
              },
            ],
          })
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

  it("sends a draft to the selected SSH host and pins the new thread to it", async () => {
    const { native, createReqs, sendReqs } = makeConnectorTestNative();
    const graph = createObjectGraph({ native, capabilities: makeCaps() });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({
      kind: "connector.setTargetEnv",
      env: "ssh",
      sshHostId: "host-a",
    });
    await graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-draft",
      prompt: "Inspect the working directory",
      cli: "claude",
      idempotencyKey: "k-ssh-1",
    });
    expect(createReqs).toHaveLength(1);
    expect(createReqs[0]?.executionEnv).toBe(PbExecutionEnvironment.SSH);
    expect(createReqs[0]?.sshHostId).toBe("host-a");
    expect(sendReqs[0]?.sessionId).toBe("rchat-draft-1");
    expect(isSessionLocationPinned(graph.getState())).toBe(true);
    graph.dispose();
  });

  it("opens pair and pack-config deep links", async () => {
    const { native } = makeConnectorTestNative();
    const graph = createObjectGraph({ native, capabilities: makeCaps() });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "connector.openDeepLink",
      url: "skymythos-connector://pair?endpoint=https%3A%2F%2Fcloud.example.com&code=lc-9999&label=Harness",
    });
    expect(graph.getState().settingsSection).toBe("connector");
    expect(graph.getState().connectorDeepLinkPrefill).toMatchObject({
      endpointUrl: "https://cloud.example.com",
      pairingCode: "lc-9999",
      label: "Harness",
    });

    await graph.dispatcher.dispatch({
      kind: "connector.openDeepLink",
      url: "skymythos-connector://pack-config?server=https%3A%2F%2Fcloud.example.com&workspace=ws-remote",
    });
    const scan = graph.getState().connectorMaterialsScan;
    expect(scan?.discoveryGranted).toBe(true);
    expect(scan?.items).toHaveLength(3);
    expect(scan?.items.find((i) => i.kind === "session")?.selectedByDefault).toBe(false);
    graph.dispose();
  });

  it("scans materials, pushes staging, exports zip, and updates browser mode", async () => {
    const { native } = makeConnectorTestNative();
    const graph = createObjectGraph({ native, capabilities: makeCaps() });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "connector.pair",
      endpointUrl: "https://cloud.example.com",
      label: "Harness",
      pairingCode: "lc-9999",
    });

    await graph.dispatcher.dispatch({
      kind: "connector.scanMaterials",
      includeSessions: true,
    });

    await graph.dispatcher.dispatch({
      kind: "connector.pushMaterials",
      selectedIds: ["mat-inst-1", "mat-mcp-1"],
    });
    expect(graph.getState().connectorMaterialsPushReceipt?.stagingId).toBe("stg-1");
    expect(graph.getState().connectorMaterialsPushReceipt?.itemCount).toBe(2);

    await graph.dispatcher.dispatch({
      kind: "connector.exportMaterialsZip",
      selectedIds: ["mat-inst-1", "mat-mcp-1"],
      destinationPath: "/tmp/solir-bundle.zip",
    });
    expect(graph.getState().connectorMaterialsExportReceipt?.filePath).toBe(
      "/tmp/solir-bundle.zip"
    );

    await graph.dispatcher.dispatch({
      kind: "connector.setBrowserMode",
      mode: "attach",
    });
    expect(graph.getState().connector.profiles[0]?.capabilities?.browserMode).toBe("attach");
    expect(graph.getState().connector.profiles[0]?.capabilities?.desktopVscodeAvailable).toBe(true);
    graph.dispose();
  });
});
