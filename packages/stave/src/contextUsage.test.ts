import { describe, expect, it } from "vite-plus/test";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  TurnEventSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph, deriveSessionContextUsage } from "./index";

function makeUsageGraphEnv() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyReplayComplete = (helloFrame: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, {
      kind: FRAME_KIND.SYNC_HELLO,
      payload: helloFrame,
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
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          const boot = toBinary(
            BootstrapResponseSchema,
            create(BootstrapResponseSchema, {
              daemonEpoch: 1n,
              sessions: [{ id: "sess-solir-welcome", title: "Usage", toolId: "claude" }],
              daemonPublicKeyHex: "aa",
              clis: [
                {
                  id: "claude",
                  name: "Claude Code",
                  defaultModel: "claude-sonnet-4-6",
                  models: ["claude-sonnet-4-6"],
                  defaultContextWindow: 200_000n,
                  modelContextWindows: { "claude-sonnet-4-6": 200_000n },
                  enabled: true,
                },
                {
                  id: "codex",
                  name: "OpenAI Codex",
                  defaultModel: "gpt-5.3-codex",
                  models: ["gpt-5.3-codex", "o4-mini"],
                  defaultContextWindow: 400_000n,
                  modelContextWindows: { "gpt-5.3-codex": 400_000n, "o4-mini": 200_000n },
                  enabled: true,
                },
                {
                  id: "agy",
                  name: "Antigravity CLI",
                  defaultModel: "gemini-4-neon",
                  models: ["gemini-4-neon", "claude-opus-5-5"],
                  defaultContextWindow: 1_048_576n,
                  modelContextWindows: { "gemini-4-neon": 1_048_576n, "claude-opus-5-5": 200_000n },
                  enabled: true,
                },
              ],
            })
          );
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: boot,
            })
          );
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
    emitTurnCompletedWithUsage(sessionId: string, cli: string, model: string) {
      const payload = toBinary(
        TurnEventSchema,
        create(TurnEventSchema, {
          sessionId,
          runId: "run-usage-1",
          usage: {
            inputTokens: 12_000n,
            cachedTokens: 4_000n,
            cacheWriteTokens: 1_500n,
            outputTokens: 800n,
            totalTokens: 16_800n,
            contextWindow: 1_048_576n,
            costUsd: 0.425,
            model,
            cli,
            source: "reported",
          },
        })
      );
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.SESSIONS,
          op: SyncDeltaOp.TURN_COMPLETED,
          epoch: 1n,
          seq: 1n,
          sessionId,
          payload,
        })
      );
    },
  };
}

describe("Per-CLI context window usage derivation", () => {
  it("resolves per-CLI and per-model context windows and estimates local usage before turns", async () => {
    const env = makeUsageGraphEnv();
    const graphWithBlocks = createObjectGraph({
      native: env.native,
      capabilities: env.capabilities,
      seedBlocks: {
        "sess-solir-welcome": [
          {
            id: "b1",
            sessionId: "sess-solir-welcome",
            role: "user",
            kind: "text",
            content: "a".repeat(700),
            createdAt: "2026-12-11T00:00:00Z",
          },
        ],
      },
    });
    await graphWithBlocks.dispatcher.dispatch({ kind: "session.bootstrap" });

    // Claude default 200K + 700 chars (~200 tokens)
    const claudeUsage = deriveSessionContextUsage(graphWithBlocks.getState());
    expect(claudeUsage.cli).toBe("claude");
    expect(claudeUsage.contextWindow).toBe(200_000);
    expect(claudeUsage.usedTokens).toBe(200);
    expect(claudeUsage.source).toBe("estimated");
    graphWithBlocks.dispose();

    // Unlocked blank session switches to agy: 1M for gemini-4-neon, 200K for claude-opus-5-5
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "agy" });
    expect(deriveSessionContextUsage(graph.getState()).contextWindow).toBe(1_048_576);

    await graph.dispatcher.dispatch({ kind: "nav.setModel", model: "claude-opus-5-5" });
    expect(deriveSessionContextUsage(graph.getState()).contextWindow).toBe(200_000);
    graph.dispose();
  });

  it("prefers CLI-reported TURN_COMPLETED token telemetry over local estimation", async () => {
    const env = makeUsageGraphEnv();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "nav.setCli", cli: "agy" });

    env.emitTurnCompletedWithUsage("sess-solir-welcome", "agy", "gemini-4-neon");

    const usage = deriveSessionContextUsage(graph.getState());
    expect(usage.source).toBe("reported");
    expect(usage.cli).toBe("agy");
    expect(usage.usedTokens).toBe(16_800);
    expect(usage.inputTokens).toBe(12_000);
    expect(usage.cachedTokens).toBe(4_000);
    expect(usage.cacheWriteTokens).toBe(1_500);
    expect(usage.outputTokens).toBe(800);
    expect(usage.costUsd).toBe(0.425);
    expect(usage.contextWindow).toBe(1_048_576);
    graph.dispose();
  });
});
