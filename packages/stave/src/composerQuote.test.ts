import { staleRun } from "./controllers/syncTurnReducers";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  PrepareHandoffResponseSchema,
  FRAME_KIND,
  LoadSessionBlocksResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptRequestSchema,
  UploadAttachmentRequestSchema,
  UploadAttachmentResponseSchema,
  TurnEventSchema,
  StopSessionRequestSchema,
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

function makeQuoteTestGraph(defer = false, loseStopReply = false) {
  const sends: Array<{
    sessionId: string;
    attachments: readonly string[];
    model: string;
    effort: string;
    prompt: string;
    mountedSkills: readonly string[];
    toolId: string;
    handoffContext: string;
    handoffConfirmed: boolean;
  }> = [];
  const uploaded: string[] = [];
  const completions: Array<(success: boolean, reason?: string) => void> = [];
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentPrompts: string[] = [];

  const replyOk = (reqId: string, payload: Uint8Array) => {
    const ab = toArrayBuffer(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
    for (const cb of listeners) cb(ab);
  };

  function reply(reqId: string, payload: Uint8Array) {
    if (!defer) return replyOk(reqId, payload);
    completions.push((success, reason) => {
      if (success) return replyOk(reqId, payload);
      const ab = toArrayBuffer(
        encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
          reqId,
          ok: false,
          error: { detail: "rejected", reason },
        })
      );
      for (const cb of listeners) cb(ab);
    });
  }
  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      frames.forEach((f) => {
        if (f.kind !== FRAME_KIND.RPC_REQ) return;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          replyOk(
            req.reqId,
            toBinary(
              BootstrapResponseSchema,
              create(BootstrapResponseSchema, {
                daemonEpoch: 1n,
                sessions: [
                  {
                    id: "s1",
                    title: "Main",
                    eventCount: 1,
                    toolId: "claude",
                    updatedAt: "2026-12-12T00:00:00Z",
                  },
                  { id: "s2", title: "Other", toolId: "claude", updatedAt: "2026-12-12T00:00:00Z" },
                ],
                clis: [
                  { id: "codex", name: "Codex", enabled: true, found: true },
                  { id: "claude", name: "Claude Code", enabled: true, found: true },
                ],
              })
            )
          );
        }
        if (req.op === ClefOp.SESSION_PREPARE_HANDOFF)
          replyOk(
            req.reqId,
            toBinary(
              PrepareHandoffResponseSchema,
              create(PrepareHandoffResponseSchema, {
                context: "Main",
                revision: "rev-1",
                sourceTool: "claude",
              })
            )
          );
        if (req.op === ClefOp.SESSION_STOP && !loseStopReply) {
          const stop = fromBinary(StopSessionRequestSchema, req.payload);
          replyOk(
            req.reqId,
            toBinary(
              TurnEventSchema,
              create(TurnEventSchema, {
                sessionId: stop.sessionId,
                runId: stop.expectedRunId,
                status: "stopped",
              })
            )
          );
        }
        if (req.op === ClefOp.SESSION_UPLOAD_ATTACHMENT) {
          const item = fromBinary(UploadAttachmentRequestSchema, req.payload);
          uploaded.push(item.sessionId);
          reply(
            req.reqId,
            toBinary(
              UploadAttachmentResponseSchema,
              create(UploadAttachmentResponseSchema, {
                path: item.sessionId + "/" + item.filename,
              })
            )
          );
        }
        if (req.op === ClefOp.SESSION_RECEIPT) {
          replyOk(
            req.reqId,
            toBinary(
              SendPromptResponseSchema,
              create(SendPromptResponseSchema, {
                runId: "r-1",
                userEventSeq: 1n,
                run: { sessionId: "s1", runId: "r-1", acceptedSeq: 1n, status: "done" },
              })
            )
          );
        }
        if (req.op === ClefOp.SESSION_SEND) {
          const sent = fromBinary(SendPromptRequestSchema, req.payload);
          sends.push(sent);
          sentPrompts.push(sent.prompt);
          reply(
            req.reqId,
            toBinary(
              SendPromptResponseSchema,
              create(SendPromptResponseSchema, {
                runId: "r-1",
                userEventSeq: 1n,
                run: {
                  sessionId: sent.sessionId,
                  toolId: sent.toolId,
                  runId: "r-1",
                  status: "accepted",
                  acceptedSeq: 1n,
                },
              })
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
      });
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
  return { graph, sentPrompts, sends, uploaded, completions };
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

describe("Composer target and version", () => {
  it("snapshots a send before switching and only clears the original draft", async () => {
    const { graph, completions, sends } = makeQuoteTestGraph(true);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "composer.seedDraft", text: "send this" });
    await dispatch({ kind: "composer.addAttachment", path: "first.png" });
    await dispatch({ kind: "composer.toggleSkill", name: "review" });
    await dispatch({ kind: "nav.setEffort", effort: "low" });
    await dispatch({ kind: "composer.setQuote", blockId: "a", role: "assistant", text: "A" });
    const sending = dispatch({
      kind: "chat.send",
      sessionId: "s1",
      prompt: "send this",
      cli: "claude",
      idempotencyKey: "first",
    });
    await dispatch({ kind: "session.select", sessionId: "s2" });
    expect(graph.getState().composerDraft).toBe("");
    expect(graph.getState().composerAttachments).toEqual([]);
    await dispatch({ kind: "composer.seedDraft", text: "untouched" });
    await dispatch({ kind: "composer.addAttachment", path: "second.png" });
    await dispatch({ kind: "composer.setQuote", blockId: "b", role: "assistant", text: "B" });
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    completions[0]?.(true);
    await sending;
    expect(sends[0]).toMatchObject({
      sessionId: "s1",
      prompt: "> A\n\nsend this",
      effort: "low",
      attachments: ["first.png"],
      mountedSkills: ["review"],
    });
    expect(graph.getState()).toMatchObject({
      composerDraft: "untouched",
      composerAttachments: ["second.png"],
      composerQuote: { text: "B" },
    });
    await dispatch({ kind: "session.select", sessionId: "s1" });
    expect(graph.getState()).toMatchObject({
      composerDraft: "",
      composerAttachments: [],
      composerQuote: null,
      selectedEffort: "low",
    });
    graph.dispose();
  });
  it("preserves newer text and failed submissions and omits the draft on annotation sends", async () => {
    const { graph, completions, sends } = makeQuoteTestGraph(true);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    const send = (idempotencyKey: string, isolated = false) =>
      dispatch({
        kind: "chat.send",
        sessionId: "s1",
        prompt: "hello",
        cli: "claude",
        idempotencyKey,
        isolated,
      });
    await dispatch({ kind: "composer.seedDraft", text: "hello" });
    const first = send("first");
    await dispatch({ kind: "composer.seedDraft", text: "newer" });
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    completions[0]?.(true);
    await first;
    await dispatch({ kind: "chat.stop" });
    expect(graph.getState().composerDraft).toBe("newer");
    await dispatch({ kind: "composer.addAttachment", path: "kept" });
    const failure = send("failed");
    await Promise.resolve();
    await vi.waitFor(() => expect(completions).toHaveLength(2));
    completions[1]?.(false);
    await failure;
    expect(graph.getState().blocksById["blk-user-failed"]).toBeUndefined();
    expect(graph.getState().composerAttachments).toEqual(["kept"]);
    const annotation = send("notes", true);
    await vi.waitFor(() => expect(completions).toHaveLength(3));
    completions[2]?.(true);
    await annotation;
    expect(sends[2]?.attachments).toEqual([]);
    expect(graph.getState()).toMatchObject({
      composerDraft: "newer",
      composerAttachments: ["kept"],
    });
    graph.dispose();
  });
  it("requires an editable handoff and sends exactly once on the same Thread", async () => {
    const { graph, sends } = makeQuoteTestGraph();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "nav.setCli", cli: "codex" });
    const send = () =>
      dispatch({
        kind: "chat.send",
        sessionId: "s1",
        prompt: "continue",
        cli: "codex",
        idempotencyKey: "switch",
      });
    await send();
    const review = graph.getState().composerReview;
    expect(review).toMatchObject({
      fromCli: "claude",
      toCli: "codex",
      handoff: expect.stringContaining("Main"),
    });
    expect(sends).toHaveLength(0);
    await dispatch({ kind: "composer.cancelSend", id: review?.id ?? "" });
    expect(graph.getState().sessions.find((s) => s.id === "s1")?.cli).toBe("claude");
    await send();
    const id = graph.getState().composerReview?.id ?? "";
    const confirm = () =>
      dispatch({
        kind: "composer.confirmSend",
        id,
        handoff: "Keep the CLI intact.",
        baseline: "head",
        untracked: [],
      });
    await Promise.all([confirm(), confirm()]);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      sessionId: "s1",
      toolId: "codex",
      handoffConfirmed: true,
      handoffContext: "Keep the CLI intact.",
      handoffRevision: "rev-1",
    });
    expect(graph.getState().activeSessionId).toBe("s1");
    graph.dispose();
  });
  it("opens a handoff when the receiver changed behind the same runtime", async () => {
    const { graph, completions, sends } = makeQuoteTestGraph(true);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "composer.seedDraft", text: "continue" });
    const pending = dispatch({
      kind: "chat.send",
      sessionId: "s1",
      cli: "claude",
      prompt: "continue",
      idempotencyKey: "new-account",
    });
    await vi.waitFor(() => expect(completions).toHaveLength(1));
    completions[0]?.(false, "HANDOFF_REQUIRED");
    await pending;
    expect(graph.getState().composerReview?.handoffRevision).toBe("rev-1");
    expect(graph.getState().composerDraft).toBe("continue");
    expect(graph.getState().isStreaming).toBe(false);
    expect(sends).toHaveLength(1);
    graph.dispose();
  });
  it("recovers a lost acceptance reply without a second paid send", async () => {
    vi.useFakeTimers();
    const { graph, sends } = makeQuoteTestGraph(true);
    try {
      const { dispatch } = graph.dispatcher;
      await dispatch({ kind: "session.bootstrap" });
      const pending = dispatch({
        kind: "chat.send",
        sessionId: "s1",
        cli: "claude",
        prompt: "review",
        idempotencyKey: "lost",
      });
      await vi.advanceTimersByTimeAsync(30001);
      await pending;
      expect(graph.getState().sessions.find((s) => s.id === "s1")?.latestRun?.status).toBe("done");
      expect(graph.getState().isStreaming).toBe(false);
      expect(sends).toHaveLength(1);
    } finally {
      graph.dispose();
      vi.useRealTimers();
    }
  });
  it("blocks handoff after a lost stop reply and preserves the unsent draft", async () => {
    vi.useFakeTimers();
    const { graph, sends } = makeQuoteTestGraph(false, true);
    try {
      const { dispatch } = graph.dispatcher;
      await dispatch({ kind: "session.bootstrap" });
      await dispatch({
        kind: "chat.send",
        sessionId: "s1",
        cli: "claude",
        prompt: "start",
        idempotencyKey: "first",
      });
      await dispatch({ kind: "nav.setCli", cli: "codex" });
      await dispatch({ kind: "composer.seedDraft", text: "next" });
      const stopping = dispatch({ kind: "chat.stop" });
      expect(graph.getState().stopBySession.s1).toBe("stopping");
      await vi.advanceTimersByTimeAsync(10001);
      await stopping;
      expect(graph.getState().stopBySession.s1).toBe("recheck");
      await dispatch({
        kind: "chat.send",
        sessionId: "s1",
        cli: "codex",
        prompt: "next",
        idempotencyKey: "second",
      });
      expect(graph.getState()).toMatchObject({
        isStreaming: true,
        composerDraft: "next",
        composerReview: null,
      });
      expect(sends).toHaveLength(1);
    } finally {
      graph.dispose();
      vi.useRealTimers();
    }
  });
  it("rejects a stale handoff without clearing a newer draft", async () => {
    const { graph, sends } = makeQuoteTestGraph();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "nav.setCli", cli: "codex" });
    await dispatch({
      kind: "chat.send",
      sessionId: "s1",
      cli: "codex",
      prompt: "old",
      idempotencyKey: "stale",
    });
    const id = graph.getState().composerReview?.id ?? "";
    await dispatch({ kind: "composer.seedDraft", text: "newer" });
    await dispatch({
      kind: "composer.confirmSend",
      id,
      handoff: "obsolete",
      baseline: "head",
      untracked: [],
    });
    expect(graph.getState()).toMatchObject({
      composerDraft: "newer",
      composerSending: false,
      composerReview: null,
    });
    expect(sends).toHaveLength(0);
    graph.dispose();
  });
  it("keeps the original image and uses the rendered format until annotations are cleared", async () => {
    const { graph, uploaded } = makeQuoteTestGraph();
    const { dispatch } = graph.dispatcher;
    try {
      await dispatch({ kind: "session.bootstrap" });
      const viewKey = graph.getState().sessionViewKey;
      await dispatch({
        kind: "composer.uploadAttachment",
        viewKey,
        filename: "Plan.webp",
        contentBase64: "YQ==",
        mediaType: "image/webp",
      });
      const path = graph.getState().composerAttachments[0] ?? "";
      const source = "data:image/webp;base64,YQ==";
      const mark = { x: 0.2, y: 0.8, width: 0, height: 0, text: "align" };
      const change = {
        kind: "composer.markup",
        viewKey,
        path,
        source,
        name: "Plan.webp",
        nonce: graph.getState().composerDraftNonce,
        marks: [mark],
        rendered: "data:image/png;base64,Yg==",
      } as const;
      const current = () => graph.getState().pendingAttachments.get(path);
      await dispatch(change);
      expect(current()).toMatchObject({
        filename: "Plan.png",
        content: Uint8Array.of(98),
        markup: { source, marks: [mark] },
      });
      await expect(dispatch(change)).rejects.toThrow("Draft changed");
      await dispatch({
        ...change,
        nonce: graph.getState().composerDraftNonce,
        rendered: "data:image/jpeg;base64,Yw==",
      });
      expect(current()?.filename).toBe("Plan.jpg");
      await dispatch({
        ...change,
        nonce: graph.getState().composerDraftNonce,
        rendered: source,
        marks: [],
      });
      expect(current()).toEqual({ filename: "Plan.webp", content: Uint8Array.of(97) });
      expect(graph.getState().composerAttachments).toEqual([path]);
      expect(uploaded).toEqual([]);
    } finally {
      graph.dispose();
    }
  });
  it("stages files locally in the original draft until the user sends it", async () => {
    const { graph, completions, uploaded } = makeQuoteTestGraph(true);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    const viewKey = graph.getState().sessionViewKey;
    await dispatch({ kind: "session.select", sessionId: "s2" });
    const upload = dispatch({
      kind: "composer.uploadAttachment",
      viewKey,
      filename: "same.png",
      contentBase64: "YQ==",
      mediaType: "image/png",
    });
    await upload;
    expect(uploaded).toEqual([]);
    expect(graph.getState().composerAttachments).toEqual([]);
    await dispatch({ kind: "session.select", sessionId: "s1" });
    const label = graph.getState().composerAttachments[0] ?? "";
    expect(label).toMatch(/^draft:.*\/same.png$/);
    expect(graph.getState().composerPreviews.get(label)).toBe("data:image/png;base64,YQ==");
    const send = dispatch({
      kind: "chat.send",
      sessionId: "s1",
      prompt: "inspect",
      cli: "claude",
      idempotencyKey: "attach",
    });
    await vi.waitFor(() => expect(uploaded).toEqual(["s1"]));
    completions[0]?.(true);
    await vi.waitFor(() => expect(completions).toHaveLength(2));
    completions[1]?.(true);
    await send;
    expect(graph.getState().pendingAttachments.size).toBe(0);
    graph.dispose();
  });
});

const relayEvent = (status: string, runId = "current", acceptedSeq = 7n) =>
  create(TurnEventSchema, { sessionId: "s1", runId, acceptedSeq, status });

it("ignores old outcomes, late receipts and starts after stop or recovery", () => {
  expect(staleRun(relayEvent("running"), relayEvent("done", "old", 1n))).toBe(true);
  expect(staleRun(relayEvent("running"), relayEvent("accepted"))).toBe(true);
  expect(staleRun(relayEvent("stopping"), relayEvent("running"))).toBe(true);
  expect(staleRun(relayEvent("done"), relayEvent("running"))).toBe(true);
  expect(staleRun(relayEvent("unknown"), relayEvent("running"))).toBe(true);
  expect(staleRun(relayEvent("unknown"), relayEvent("stopped"))).toBe(false);
  expect(staleRun(relayEvent("done"), relayEvent("accepted", "next", 11n))).toBe(false);
});
