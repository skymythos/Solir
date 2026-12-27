import { afterEach, describe, expect, it } from "vite-plus/test";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  PluginActionRequestSchema,
  PluginActionResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  SessionTakeoverLocalRequestSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { SessionIntegrationBar } from "../components/workspace/SessionIntegrationBar";

afterEach(cleanup);

function createIntegrationTestGraph(initialPrUrls: string[], returnRouteActive: boolean) {
  const sentRequests: RpcRequest[] = [];
  const listeners = new Set<(frame: ArrayBuffer) => void>();

  const respond = (reqId: string, payload: Uint8Array) => {
    const rpcRes = create(RpcResponseSchema, { reqId, ok: true, payload });
    const frameBytes = encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, rpcRes);
    const buf = toArrayBuffer(frameBytes);
    queueMicrotask(() => {
      for (const cb of listeners) cb(buf);
    });
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentRequests.push(req);
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          respond(
            req.reqId,
            toBinary(
              BootstrapResponseSchema,
              create(BootstrapResponseSchema, {
                daemonEpoch: 1n,
                daemonPublicKeyHex: "aa",
                sessions: [
                  {
                    id: "sess-im-1",
                    title: "IM Bridge Session",
                    toolId: "codex",
                    updatedAt: "2026-01-01T00:00:00Z",
                    source: "solir.feishu",
                    returnRoutePluginId: "solir.feishu",
                    returnRouteActive,
                    boundPrUrls: initialPrUrls,
                  },
                ],
              })
            )
          );
          continue;
        }
        if (req.op === ClefOp.SESSION_TAKEOVER_LOCAL) {
          const input = fromBinary(SessionTakeoverLocalRequestSchema, req.payload);
          const sessionMsg = create(SessionSchema, {
            id: input.sessionId,
            title: "IM Bridge Session",
            returnRoutePluginId: "solir.feishu",
            returnRouteActive: false,
            boundPrUrls: initialPrUrls,
          });
          respond(req.reqId, toBinary(SessionSchema, sessionMsg));
          continue;
        }
        if (req.op === ClefOp.PLUGINS_ACTION) {
          const actionRes = create(PluginActionResponseSchema, {
            ok: true,
            message: "polled",
          });
          respond(req.reqId, toBinary(PluginActionResponseSchema, actionRes));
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
        return "aa".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "aa".repeat(32),
          signatureHex: "bb".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  return { graph, sentRequests };
}

describe("SessionIntegrationBar", () => {
  it("renders return route badge, PR chips, takeover and poll_now dispatches", async () => {
    const { graph, sentRequests } = createIntegrationTestGraph(
      ["https://github.com/octo/skybot/pull/88"],
      true
    );

    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-im-1" });
    });

    const view = render(
      <StaveProvider graph={graph}>
        <SessionIntegrationBar />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-session-integration-bar")).toBeTruthy();
    expect(view.getByText("feishu")).toBeTruthy();
    expect(view.getByText("octo/skybot#88")).toBeTruthy();

    fireEvent.click(view.getByTestId("solir-check-prs-btn"));
    await waitFor(() => {
      expect(sentRequests.some((r) => r.op === ClefOp.PLUGINS_ACTION)).toBe(true);
    });
    const actionReq = sentRequests.find((r) => r.op === ClefOp.PLUGINS_ACTION);
    expect(actionReq).toBeDefined();
    if (actionReq) {
      const parsed = fromBinary(PluginActionRequestSchema, actionReq.payload);
      expect(parsed.pluginId).toBe("solir.github");
      expect(parsed.action).toBe("poll_now");
    }

    fireEvent.click(view.getByTestId("solir-takeover-local-btn"));
    await waitFor(() => {
      expect(sentRequests.some((r) => r.op === ClefOp.SESSION_TAKEOVER_LOCAL)).toBe(true);
    });
    const takeoverReq = sentRequests.find((r) => r.op === ClefOp.SESSION_TAKEOVER_LOCAL);
    expect(takeoverReq).toBeDefined();
    if (takeoverReq) {
      const parsed = fromBinary(SessionTakeoverLocalRequestSchema, takeoverReq.payload);
      expect(parsed.sessionId).toBe("sess-im-1");
    }
    graph.dispose();
  });

  it("renders nothing when return route is inactive and no PRs are bound", async () => {
    const { graph } = createIntegrationTestGraph([], false);
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-im-1" });
    });
    const view = render(
      <StaveProvider graph={graph}>
        <SessionIntegrationBar />
      </StaveProvider>
    );
    expect(view.queryByTestId("solir-session-integration-bar")).toBeNull();
    graph.dispose();
  });
});
