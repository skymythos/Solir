import { describe, expect, it } from "vitest";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  LoadSessionBlocksResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent } from "./index";

function makeCapabilities(): Capabilities {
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

function makeQuoteTestGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentPrompts: string[] = [];

  const replyOk = (reqId: string, payload: Uint8Array) => {
    const ab = toArrayBuffer(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
    for (const cb of listeners) cb(ab);
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          replyOk(
            req.reqId,
            toBinary(
              BootstrapResponseSchema,
              create(BootstrapResponseSchema, {
                daemonEpoch: 1n,
                sessions: [
                  { id: "s1", title: "Main", toolId: "claude", updatedAt: "2026-12-12T00:00:00Z" },
                  { id: "s2", title: "Other", toolId: "claude", updatedAt: "2026-12-12T00:00:00Z" },
                ],
                clis: [{ id: "claude", name: "Claude Code", enabled: true, found: true }],
              })
            )
          );
        }
        if (req.op === ClefOp.SESSION_SEND) {
          const sent = fromBinary(SendPromptRequestSchema, req.payload);
          sentPrompts.push(sent.prompt);
          replyOk(
            req.reqId,
            toBinary(
              SendPromptResponseSchema,
              create(SendPromptResponseSchema, { runId: "r-1", userEventSeq: 1n })
            )
          );
        }
        if (req.op === ClefOp.SESSION_LOAD_BLOCKS) {
          replyOk(
            req.reqId,
            toBinary(
              LoadSessionBlocksResponseSchema,
              create(LoadSessionBlocksResponseSchema, { sessionId: "s2" })
            )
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
          signatureHex: "11".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const graph = createObjectGraph({ native, capabilities: makeCapabilities() });
  return { graph, sentPrompts };
}

describe("composerQuote follow-up workflow", () => {
  it("sets, clears, composes into chat.send, and clears on session switch", async () => {
    const { graph, sentPrompts } = makeQuoteTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const externalParsed = parseExternalAppIntent({
      kind: "composer.setQuote",
      blockId: "blk-1",
      role: "assistant",
      sourceLabel: "claude-sonnet-4-6",
      text: "line one\nline two",
    });
    expect(externalParsed.kind).toBe("composer.setQuote");
    await graph.dispatcher.dispatch(externalParsed);

    expect(graph.getState().composerQuote).toMatchObject({
      blockId: "blk-1",
      role: "assistant",
      sourceLabel: "claude-sonnet-4-6",
      text: "line one\nline two",
      nonce: 1,
    });

    await graph.dispatcher.dispatch({ kind: "composer.clearQuote" });
    expect(graph.getState().composerQuote).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "composer.setQuote",
      blockId: "blk-2",
      role: "assistant",
      text: "first line\nsecond line",
    });
    expect(graph.getState().composerQuote?.sourceLabel).toBe("Solir");
    expect(graph.getState().composerQuote?.nonce).toBe(2);

    await graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "s1",
      prompt: "explain step two",
      cli: "claude",
      idempotencyKey: "k-quote-1",
    });

    expect(sentPrompts[0]).toBe("> first line\n> second line\n\nexplain step two");
    expect(graph.getState().composerQuote).toBeNull();
    expect(graph.getState().blocksById["blk-user-k-quote-1"]?.content).toBe(
      "> first line\n> second line\n\nexplain step two"
    );

    await graph.dispatcher.dispatch({
      kind: "composer.setQuote",
      blockId: "blk-3",
      role: "user",
      text: "my own note",
    });
    expect(graph.getState().composerQuote?.sourceLabel).toBe("You");

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "s2" });
    expect(graph.getState().composerQuote).toBeNull();

    graph.dispose();
  });
});
