import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  BlobFetchResponseSchema,
  encodeBinaryFrame,
  encodeBinaryChunk,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionA2uiActionRequestSchema,
  SendPromptResponseSchema,
  toArrayBuffer,
  toBinary,
  type StreamBlock,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  A2UI_BASIC_CATALOG_ID,
  createObjectGraph,
  getPointerValue,
  parseA2uiNDJSON,
  parseExternalAppIntent,
  reduceA2uiMessages,
  resolveActionContext,
  resolveDynamicValue,
  setPointerValue,
} from "./index";

const SAMPLE_NDJSON = [
  JSON.stringify({
    version: "1.0",
    createSurface: {
      surfaceId: "surf-test",
      catalogId: A2UI_BASIC_CATALOG_ID,
      components: [
        { id: "root", component: "Column", children: ["name", "btn"] },
        { id: "name", component: "TextField", label: "Name", value: { "@path": "/user/name" } },
        {
          id: "btn",
          component: "Button",
          child: "btnTxt",
          action: { event: { name: "save", context: { name: { "@path": "/user/name" } } } },
        },
        { id: "btnTxt", component: "Text", text: "Save" },
      ],
      dataModel: { user: { name: "Ada" }, temp: "drop-me" },
    },
  }),
  JSON.stringify({
    version: "1.0",
    updateDataModel: { surfaceId: "surf-test", path: "/temp", value: null },
  }),
].join("\n");

function makeTestCapabilities(): Capabilities {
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

function makeA2uiTestNative(opts?: { readonly blobText?: string }) {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const actionRequests: {
    readonly op: number;
    readonly actionName: string;
    readonly contextJson: string;
  }[] = [];
  const cacheMap = new Map<string, ArrayBuffer>();

  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.SESSION_A2UI_ACTION) {
          const parsed = fromBinary(SessionA2uiActionRequestSchema, req.payload);
          actionRequests.push({
            op: req.op,
            actionName: parsed.actionName,
            contextJson: parsed.contextJson,
          });
          const resPayload = toBinary(
            SendPromptResponseSchema,
            create(SendPromptResponseSchema, { runId: "run-1", userEventSeq: 12n })
          );
          emitToClient(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: resPayload,
            })
          );
        }
      }
    },
    onFrame: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get(handle) {
        return cacheMap.get(handle) ?? null;
      },
      async put(handle, bytes) {
        cacheMap.set(handle, bytes);
      },
      async evict(handle) {
        cacheMap.delete(handle);
      },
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
          signatureHex: "sig-ok",
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  if (opts?.blobText) {
    const sha = "a".repeat(64);
    cacheMap.set(
      `solir://attachments/s1/${sha}`,
      toArrayBuffer(new TextEncoder().encode(opts.blobText))
    );
  }

  return { native, actionRequests, emitToClient, cacheMap };
}

describe("A2UI v1.0 inline engine and Stave integration", () => {
  it("parses v1.0 NDJSON, handles JSON pointers safely, and resolves dynamic context", () => {
    const msgs = parseA2uiNDJSON(SAMPLE_NDJSON);
    const snap = reduceA2uiMessages(null, msgs);
    expect(snap).not.toBeNull();
    expect(snap?.surfaceId).toBe("surf-test");
    expect(getPointerValue(snap!.dataModel, "/user/name")).toBe("Ada");
    expect(getPointerValue(snap!.dataModel, "/temp")).toBeUndefined();

    const updated = setPointerValue(snap!.dataModel, "/user/name", "Grace");
    expect(getPointerValue(updated, "/user/name")).toBe("Grace");
    expect(getPointerValue(snap!.dataModel, "/user/name")).toBe("Ada");

    const polluted = setPointerValue(updated, "/__proto__/polluted", true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(polluted).toBe(updated);

    expect(resolveDynamicValue(updated, { "@path": "name" }, "/user")).toBe("Grace");
    expect(resolveActionContext(updated, { who: { "@path": "/user/name" } })).toEqual({
      who: "Grace",
    });

    const afterDelete = reduceA2uiMessages(snap, [
      { version: "1.0", deleteSurface: { surfaceId: "surf-test" } },
    ]);
    expect(afterDelete?.deleted).toBe(true);
  });

  it("isolates ObjectGraph instances (INV-02), hydrates offloaded blobs (INV-08), and dispatches Clef RPC", async () => {
    const sha = "a".repeat(64);
    const seedA: StreamBlock = {
      id: "blk-a2ui-1",
      sessionId: "s1",
      role: "assistant",
      kind: "a2ui",
      content: "",
      meta: {
        surfaceId: "surf-test",
        catalogId: A2UI_BASIC_CATALOG_ID,
        protocolVersion: "1.0",
        attachmentUri: `solir://attachments/s1/${sha}`,
      },
      createdAt: "2026-12-12T00:00:00Z",
    };

    const envA = makeA2uiTestNative({ blobText: SAMPLE_NDJSON });
    const envB = makeA2uiTestNative();
    const graphA = createObjectGraph({
      native: envA.native,
      capabilities: makeTestCapabilities(),
      seedBlocks: { s1: [seedA] },
    });
    const graphB = createObjectGraph({
      native: envB.native,
      capabilities: makeTestCapabilities(),
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(graphA.getA2uiSurfaceSnapshot("blk-a2ui-1")?.snapshot?.surfaceId).toBe("surf-test");
    expect(graphB.getA2uiSurfaceSnapshot("blk-a2ui-1")).toBeUndefined();

    await graphA.dispatcher.dispatch({
      kind: "a2ui.setDataValue",
      blockId: "blk-a2ui-1",
      path: "/user/name",
      value: "Linus",
    });
    expect(
      getPointerValue(
        graphA.getA2uiSurfaceSnapshot("blk-a2ui-1")!.snapshot!.dataModel,
        "/user/name"
      )
    ).toBe("Linus");

    await graphA.dispatcher.dispatch({
      kind: "a2ui.submitAction",
      sessionId: "s1",
      blockId: "blk-a2ui-1",
      surfaceId: "surf-test",
      sourceComponentId: "btn",
      actionName: "save",
      context: { name: "Linus" },
      idempotencyKey: "k-1",
    });
    expect(envA.actionRequests).toEqual([
      {
        op: ClefOp.SESSION_A2UI_ACTION,
        actionName: "save",
        contextJson: '{"name":"Linus"}',
      },
    ]);
    expect(graphA.getA2uiSurfaceSnapshot("blk-a2ui-1")?.lastSubmittedAction).toBe("save");

    const parsedExternal = parseExternalAppIntent({
      kind: "a2ui.setDataValue",
      blockId: "blk-a2ui-1",
      path: "/user/name",
      value: "External",
    });
    expect(parsedExternal.kind).toBe("a2ui.setDataValue");

    graphA.dispose();
    graphB.dispose();
  });
});

it("correlates binary replies by request and evicts both cache layers", async () => {
  const env = makeA2uiTestNative();
  const ids: string[] = [];
  const sha = "a".repeat(64);
  const link = {
    ...env.native.link,
    async send(frame: ArrayBuffer) {
      const [decoded] = decodeBinaryFramesChunked(new Uint8Array(frame)).frames;
      if (!decoded) throw new Error("missing request");
      const req = decodeProtoFrame(RpcRequestSchema, decoded);
      ids.push(req.reqId);
    },
  };
  const graph = createObjectGraph({
    native: { ...env.native, link },
    capabilities: makeTestCapabilities(),
  });
  function reply(id: string, sendChunk = true) {
    if (sendChunk)
      env.emitToClient(
        encodeBinaryFrame(FRAME_KIND.BLOB_CHUNK, encodeBinaryChunk(id, new Uint8Array([7])))
      );
    env.emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId: id,
        ok: true,
        payload: toBinary(
          BlobFetchResponseSchema,
          create(BlobFetchResponseSchema, { sha256: sha, totalBytes: 1n })
        ),
      })
    );
  }
  const first = graph.clef.readBlob("s1", sha);
  const second = graph.clef.readBlob("s2", sha);
  await Promise.resolve();
  expect(ids).toHaveLength(2);
  for (const reqId of ids.toReversed()) reply(reqId);
  expect(await Promise.all([first, second])).toEqual([new Uint8Array([7]), new Uint8Array([7])]);
  expect(env.cacheMap.size).toBe(2);
  env.cacheMap.clear();
  expect(await graph.clef.readBlob("s1", sha)).toEqual(new Uint8Array([7]));
  const handle = `solir://attachments/s1/${sha}`;
  await graph.dispatcher.dispatch({ kind: "cache.evict", handle });
  const pending = graph.clef.readBlob("s1", sha);
  await Promise.resolve();
  expect(ids).toHaveLength(3);
  reply(ids[2] ?? "", false);
  await expect(pending).rejects.toThrow("Incomplete attachment response");
  graph.dispose();
});
