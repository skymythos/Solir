import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  DetectHostAppsResponseSchema,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ItemDeltaSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionRevertedPayloadSchema,
  StorageCleanupRunRequestSchema,
  StorageCleanupRunResponseSchema,
  StorageCleanupScanResponseSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent, parseIntentAtBoundary } from "./index";

type RpcResponder = (req: RpcRequest) => Uint8Array | null;

function createWave2dHarness(customHandler?: RpcResponder) {
  const storageMap = new Map<string, string>();
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  const openInHostCalls: Array<{ readonly path: string; readonly app?: string }> = [];

  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId,
        ok: true,
        payload,
      })
    );
  };

  const emitSyncDelta = (
    op: SyncDeltaOp,
    payload: Uint8Array,
    opts?: { readonly topic?: SyncTopic; readonly seq?: bigint; readonly sessionId?: string }
  ) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: opts?.topic ?? SyncTopic.SESSIONS,
        epoch: 1n,
        seq: opts?.seq ?? 0n,
        op,
        sessionId: opts?.sessionId ?? "",
        payload,
      })
    );
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentRequests.push(req);
        const payload = customHandler?.(req) ?? null;
        if (payload !== null) {
          replyOk(req.reqId, payload);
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
        return "33".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "33".repeat(32),
          signatureHex: "ef".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {
      file: {
        async pickDirectory() {
          return "/tmp/work";
        },
        async openInHost(path: string, app?: string) {
          openInHostCalls.push({ path, app });
        },
      },
    },
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: true,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({
    native,
    capabilities,
    seedBlocks: {
      "sess-solir-welcome": [
        {
          id: "blk-seed-1",
          sessionId: "sess-solir-welcome",
          role: "user",
          kind: "text",
          content: "Initial prompt",
          createdAt: "2026-12-14T11:00:00Z",
        },
      ],
    },
  });

  return { graph, sentRequests, openInHostCalls, emitSyncDelta };
}

describe("Wave 2D Stave structural slice, host apps, and storage cleanup", () => {
  it("parses workspace.openInHost (with app), tools.detectHostApps, storage.cleanupScan, and storage.cleanupRun at L0", () => {
    const extOpen = parseExternalAppIntent({
      kind: "workspace.openInHost",
      path: "  /tmp/repo  ",
      app: "  cursor  ",
    });
    const parsedOpen = parseIntentAtBoundary(extOpen);
    expect(parsedOpen).toEqual({
      ok: true,
      intent: { kind: "workspace.openInHost", path: "/tmp/repo", app: "cursor" },
    });

    expect(
      parseIntentAtBoundary({ kind: "workspace.openInHost", path: "   ", app: "vscode" }).ok
    ).toBe(false);

    const extDetect = parseExternalAppIntent({ kind: "tools.detectHostApps" });
    expect(parseIntentAtBoundary(extDetect).ok).toBe(true);

    const extScan = parseExternalAppIntent({ kind: "storage.cleanupScan" });
    expect(parseIntentAtBoundary(extScan).ok).toBe(true);

    const extRun = parseExternalAppIntent({
      kind: "storage.cleanupRun",
      categoryIds: ["  temp_cache  ", ""],
      compactColdSessions: true,
      rebuildSearchIndex: false,
    });
    expect(parseIntentAtBoundary(extRun)).toEqual({
      ok: true,
      intent: {
        kind: "storage.cleanupRun",
        categoryIds: ["temp_cache"],
        compactColdSessions: true,
        rebuildSearchIndex: false,
      },
    });

    expect(
      parseIntentAtBoundary({
        kind: "storage.cleanupRun",
        categoryIds: [],
        compactColdSessions: false,
        rebuildSearchIndex: false,
      }).ok
    ).toBe(false);

    expect(
      parseIntentAtBoundary({
        kind: "storage.cleanupRun",
        categoryIds: [],
        rebuildSearchIndex: true,
      }).ok
    ).toBe(true);
  });

  it("forwards optional app parameter on workspace.openInHost and detects host apps via Clef RPC", async () => {
    const { graph, sentRequests, openInHostCalls } = createWave2dHarness((req) => {
      if (req.op === ClefOp.TOOLS_DETECT_HOST_APPS) {
        return toBinary(
          DetectHostAppsResponseSchema,
          create(DetectHostAppsResponseSchema, {
            discoveryGranted: true,
            apps: [
              {
                id: "cursor",
                name: "Cursor",
                category: "editor",
                appPath: "/Applications/Cursor.app",
                installed: true,
              },
              {
                id: "ghostty",
                name: "Ghostty",
                category: "terminal",
                appPath: "/Applications/Ghostty.app",
                installed: true,
              },
            ],
          })
        );
      }
      return null;
    });

    await graph.dispatcher.dispatch({
      kind: "workspace.openInHost",
      path: "/tmp/solir",
      app: "cursor",
    });
    await graph.dispatcher.dispatch({
      kind: "workspace.openInHost",
      path: "/tmp/solir",
    });
    expect(openInHostCalls).toEqual([
      { path: "/tmp/solir", app: "cursor" },
      { path: "/tmp/solir", app: undefined },
    ]);

    await graph.dispatcher.dispatch({ kind: "tools.detectHostApps" });
    const state = graph.getState();
    expect(state.hostAppsDiscoveryGranted).toBe(true);
    expect(state.hostApps).toEqual([
      {
        id: "cursor",
        name: "Cursor",
        category: "editor",
        appPath: "/Applications/Cursor.app",
        installed: true,
      },
      {
        id: "ghostty",
        name: "Ghostty",
        category: "terminal",
        appPath: "/Applications/Ghostty.app",
        installed: true,
      },
    ]);
    expect(sentRequests.map((r) => r.op)).toEqual([ClefOp.TOOLS_DETECT_HOST_APPS]);
    graph.dispose();
  });

  it("scans and executes storage cleanup via Clef RPC and updates scan totals", async () => {
    const { graph, sentRequests } = createWave2dHarness((req) => {
      if (req.op === ClefOp.STORAGE_CLEANUP_SCAN) {
        return toBinary(
          StorageCleanupScanResponseSchema,
          create(StorageCleanupScanResponseSchema, {
            totalBytes: 3072n,
            categories: [
              {
                id: "blob_cache",
                label: "Blob Cache",
                bytes: 2048n,
                itemCount: 4,
                safeDefault: true,
              },
              {
                id: "orphan_logs",
                label: "Orphan Logs",
                bytes: 1024n,
                itemCount: 2,
                safeDefault: false,
              },
            ],
          })
        );
      }
      if (req.op === ClefOp.STORAGE_CLEANUP_RUN) {
        const input = fromBinary(StorageCleanupRunRequestSchema, req.payload);
        expect(input.categoryIds).toEqual(["blob_cache"]);
        expect(input.compactColdSessions).toBe(true);
        expect(input.rebuildSearchIndex).toBe(true);
        return toBinary(
          StorageCleanupRunResponseSchema,
          create(StorageCleanupRunResponseSchema, {
            bytesFreed: 2048n,
            itemsRemoved: 4,
            sessionsArchived: 2,
            indexRebuilt: true,
            warnings: ["skipped locked lockfile"],
          })
        );
      }
      return null;
    });

    await graph.dispatcher.dispatch({ kind: "storage.cleanupScan" });
    expect(graph.getState().storageCleanupBusy).toBe(false);
    expect(graph.getState().storageCleanupScan).toEqual({
      totalBytes: 3072,
      categories: [
        {
          id: "blob_cache",
          label: "Blob Cache",
          bytes: 2048,
          itemCount: 4,
          safeDefault: true,
        },
        {
          id: "orphan_logs",
          label: "Orphan Logs",
          bytes: 1024,
          itemCount: 2,
          safeDefault: false,
        },
      ],
    });

    await graph.dispatcher.dispatch({
      kind: "storage.cleanupRun",
      categoryIds: ["blob_cache"],
      compactColdSessions: true,
      rebuildSearchIndex: true,
    });

    const after = graph.getState();
    expect(after.storageCleanupBusy).toBe(false);
    expect(after.lastStorageCleanupResult).toEqual({
      bytesFreed: 2048,
      itemsRemoved: 4,
      sessionsArchived: 2,
      indexRebuilt: true,
      warnings: ["skipped locked lockfile"],
    });
    expect(after.storageCleanupScan?.totalBytes).toBe(1024);
    expect(after.storageCleanupScan?.categories[0]?.bytes).toBe(0);
    expect(after.storageCleanupScan?.categories[0]?.itemCount).toBe(0);
    expect(sentRequests.map((r) => r.op)).toEqual([
      ClefOp.STORAGE_CLEANUP_SCAN,
      ClefOp.STORAGE_CLEANUP_RUN,
    ]);
    graph.dispose();
  });

  it("keeps blockDescriptorsBySession referentially identical across ITEM_DELTA streaming appends", () => {
    const { graph, emitSyncDelta } = createWave2dHarness();
    const sid = "sess-solir-welcome";

    expect(graph.getState().blockDescriptorsBySession[sid]).toHaveLength(1);

    emitSyncDelta(
      SyncDeltaOp.ITEM_STARTED,
      toBinary(
        StreamBlockSchema,
        create(StreamBlockSchema, {
          id: "blk-stream-1",
          sessionId: sid,
          role: PbStreamBlockRole.ASSISTANT,
          kind: PbStreamBlockKind.TEXT,
          title: "Answer",
          content: "",
          streaming: true,
          createdAt: "2026-12-14T11:01:00Z",
          meta: {
            turnId: "turn-1",
            phase: "final_answer",
            toolKind: "",
            toolStatus: "",
            filePath: "",
            isError: false,
          },
        })
      ),
      { topic: SyncTopic.SESSIONS, seq: 1n, sessionId: sid }
    );

    const mapAfterStart = graph.getState().blockDescriptorsBySession;
    const listAfterStart = mapAfterStart[sid] ?? [];
    expect(listAfterStart).toHaveLength(2);
    const startedDesc = listAfterStart[1];
    expect(startedDesc).toMatchObject({
      id: "blk-stream-1",
      streaming: true,
      phase: "final_answer",
      turnId: "turn-1",
    });

    for (let i = 1; i <= 50; i += 1) {
      emitSyncDelta(
        SyncDeltaOp.ITEM_DELTA,
        toBinary(
          ItemDeltaSchema,
          create(ItemDeltaSchema, {
            sessionId: sid,
            blockId: "blk-stream-1",
            delta: `tok-${i} `,
          })
        ),
        { topic: SyncTopic.SESSIONS, seq: BigInt(i + 1), sessionId: sid }
      );
    }

    const activeBlock = graph.getState().blocksById["blk-stream-1"];
    expect(activeBlock?.content).toContain("tok-50 ");
    expect(graph.getState().blockDescriptorsBySession).toBe(mapAfterStart);
    expect(graph.getState().blockDescriptorsBySession[sid]).toBe(listAfterStart);

    emitSyncDelta(
      SyncDeltaOp.ITEM_COMPLETED,
      toBinary(
        StreamBlockSchema,
        create(StreamBlockSchema, {
          id: "blk-stream-1",
          sessionId: sid,
          role: PbStreamBlockRole.ASSISTANT,
          kind: PbStreamBlockKind.TEXT,
          title: "Answer",
          content: "Final text",
          streaming: false,
          createdAt: "2026-12-14T11:01:00Z",
          meta: { turnId: "turn-1", phase: "final_answer" },
        })
      ),
      { topic: SyncTopic.SESSIONS, seq: 52n, sessionId: sid }
    );

    const listAfterComplete = graph.getState().blockDescriptorsBySession[sid] ?? [];
    expect(listAfterComplete[1]?.streaming).toBe(false);

    emitSyncDelta(
      SyncDeltaOp.SESSION_REVERTED,
      toBinary(
        SessionRevertedPayloadSchema,
        create(SessionRevertedPayloadSchema, {
          sessionId: sid,
          revertedSeq: 0n,
          chatReverted: true,
        })
      ),
      { topic: SyncTopic.SESSIONS, seq: 53n, sessionId: sid }
    );
    expect(graph.getState().blockDescriptorsBySession[sid]).toBeUndefined();
    graph.dispose();
  });
});
