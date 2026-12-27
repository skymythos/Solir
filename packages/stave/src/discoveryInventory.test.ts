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
  ListToolsResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SandboxSettingsSchema,
  SetDiscoveryAccessRequestSchema,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "./index";

function bootstrapPayload(allowPathScan: boolean): Uint8Array {
  if (!allowPathScan) {
    return toBinary(BootstrapResponseSchema, create(BootstrapResponseSchema, { daemonEpoch: 1n }));
  }
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      skills: [{ id: "sk-impeccable", name: "impeccable", enabled: true, desc: "UI polish" }],
      mcpServers: [{ id: "mcp-local", name: "local-mcp", enabled: true, sourceType: "stdio" }],
    })
  );
}

function createDiscoveryHarness() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentOps: ClefOp[] = [];
  let allowPathScan = false;

  const respond = (reqId: string, payload: Uint8Array) => {
    const frame = toArrayBuffer(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
    for (const cb of listeners) cb(frame);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentOps.push(req.op);
        if (req.op === ClefOp.SANDBOX_SET_DISCOVERY) {
          const decoded = fromBinary(SetDiscoveryAccessRequestSchema, req.payload);
          allowPathScan = decoded.allowPathScan;
          respond(
            req.reqId,
            toBinary(
              SandboxSettingsSchema,
              create(SandboxSettingsSchema, {
                rootPath: "/tmp/solir-sb",
                activeProfileId: "default",
                discovery: { allowPathScan, allowAuthCheck: decoded.allowAuthCheck },
              })
            )
          );
          continue;
        }
        if (req.op === ClefOp.TOOLS_LIST) {
          respond(
            req.reqId,
            toBinary(ListToolsResponseSchema, create(ListToolsResponseSchema, { tools: [] }))
          );
          continue;
        }
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          respond(req.reqId, bootstrapPayload(allowPathScan));
          continue;
        }
        respond(req.reqId, new Uint8Array());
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
      getString() {
        return null;
      },
      setString() {},
      remove() {},
    },
    hostUI: {
      setColorScheme() {},
      async copyToClipboard() {},
      notify() {},
    },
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

  return { graph: createObjectGraph({ native, capabilities }), sentOps };
}

describe("sandbox.setDiscovery inventory refresh", () => {
  it("loads skills and mcpServers on opt-in and clears them on opt-out", async () => {
    const { graph, sentOps } = createDiscoveryHarness();

    await graph.dispatcher.dispatch({
      kind: "sandbox.setDiscovery",
      allowPathScan: true,
      allowAuthCheck: true,
    });
    expect(sentOps).toContain(ClefOp.SESSION_BOOTSTRAP);
    expect(graph.getState().skills.map((s) => s.name)).toEqual(["impeccable"]);
    expect(graph.getState().mcpServers.map((m) => m.name)).toEqual(["local-mcp"]);

    sentOps.length = 0;
    await graph.dispatcher.dispatch({
      kind: "sandbox.setDiscovery",
      allowPathScan: false,
      allowAuthCheck: false,
    });
    expect(sentOps).not.toContain(ClefOp.SESSION_BOOTSTRAP);
    expect(graph.getState().skills).toEqual([]);
    expect(graph.getState().mcpServers).toEqual([]);

    graph.dispose();
  });
});
