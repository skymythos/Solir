import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  CapabilityMode,
  ClefOp,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  SessionPredictionRequestSchema,
  SessionPredictionResponseSchema,
  SessionSchema,
  create,
  fromBinary,
  toBinary,
} from "@solir/protocol";
import { parent, sessionId, setup } from "./testSupport/continuity";
import {
  createObjectGraph,
  hasPredictionRuntime,
  parseIntentAtBoundary,
  parseExternalAppIntent,
  predictionTarget,
  visiblePrediction,
} from "./index";
import { allowNativePrediction } from "./state/promptPrediction";
import { plainSuggestion } from "./controllers/promptPrediction";
import { buildSendRequest } from "./controllers/sendDraft";

const runId = "first";
const suggestion = "Check this in both layouts.";
const op = ClefOp.SESSION_PREDICTION;

function answer(text = suggestion, source = runId, expiresAtUnixMs = BigInt(Date.now() + 600000)) {
  return toBinary(
    SessionPredictionResponseSchema,
    create(SessionPredictionResponseSchema, { runId: source, text, expiresAtUnixMs })
  );
}

async function conversation(toolId: string, content = "Next step: Test the sidebar.") {
  let promptPrediction = CapabilityMode.UNSUPPORTED;
  if (toolId === "claude" || toolId === "codex") promptPrediction = CapabilityMode.NATIVE;
  const latestRun = { sessionId, toolId, status: "done", runId, acceptedSeq: 1n };
  const api = await setup({
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          clis: [{ id: toolId, enabled: true, found: true, capabilities: { promptPrediction } }],
          sessions: [{ ...parent, toolId, latestRun }],
          projects: [{ id: "project", name: "Atlas", dir: "/tmp/atlas", coordinatorTool: toolId }],
        })
      ),
    [ClefOp.SESSION_LOAD_BLOCKS]: () =>
      toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, {
          sessionId,
          epoch: 7n,
          revision: "head",
          latestSeq: 4n,
          blocks: [
            {
              id: "answer",
              sessionId,
              toolId,
              role: PbStreamBlockRole.ASSISTANT,
              kind: PbStreamBlockKind.TEXT,
              content,
              meta: { turnId: runId, eventSeq: 4n },
            },
          ],
        })
      ),
    [op]: () => answer(),
  });
  onTestFinished(() => api.graph.dispose());
  const { state, dispatch } = api;
  expect(state().showPredictions).toBe(true);
  const target = predictionTarget(state()) ?? "unsupported";
  const act = (action: "request" | "accept" | "dismiss") =>
    dispatch({ kind: "composer.prediction", action, target });
  const edit = (text: string) =>
    dispatch({ kind: "composer.edit", text, viewKey: state().sessionViewKey });
  return { ...api, act, edit, target, hint: () => visiblePrediction(state())?.text };
}

describe("next prompt", () => {
  it.each(["codex", "claude"])(
    "prefers %s's native answer once and only fills a draft",
    async (cli) => {
      const { act, requests, hint, state, edit, host } = await conversation(cli);
      const parsed = parseIntentAtBoundary({
        kind: "chat.send" as const,
        cli,
        sessionId,
        prompt: "Hello",
        idempotencyKey: "send",
      });
      if (!parsed.ok || parsed.intent.kind !== "chat.send")
        throw new Error("Expected a send request");
      const intent = parsed.intent;
      expect(buildSendRequest(state(), intent).request.allowPrediction).toBe(true);
      expect(buildSendRequest(state(), { ...intent, isolated: true }).request.allowPrediction).toBe(
        false
      );
      await Promise.all([act("request"), act("request")]);
      expect(requests(op)).toHaveLength(1);
      expect(requests(op)[0]?.idempotencyKey).toBe("");
      expect(fromBinary(SessionPredictionRequestSchema, requests(op)[0]!.payload)).toMatchObject({
        sessionId,
        runId,
        expectedEpoch: 7n,
        cancel: false,
      });
      expect(hint()).toBe(suggestion);
      expect(state().composerDraft).toBe("");
      await act("accept");
      expect(state().composerDraft).toBe(suggestion);
      expect(host.native.storage.getString("accepted-prediction")).toBe("true");
      await edit("");
      await act("request");
      expect(hint()).toBeUndefined();
      expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
      expect(requests(op)).toHaveLength(1);
    }
  );

  it.each(["qwen", "grok", "dsh", "pi", "gemini", "agy", "opencode"])(
    "never predicts with %s even for an explicit follow-up",
    async (cli) => {
      const { act, hint, requests, state } = await conversation(cli);
      expect(allowNativePrediction(state(), cli)).toBe(false);
      expect(hasPredictionRuntime(state())).toBe(false);
      expect(predictionTarget(state())).toBeUndefined();
      await act("request");
      await act("accept");
      expect(hint()).toBeUndefined();
      expect(state().composerDraft).toBe("");
      expect(requests(op)).toHaveLength(0);
    }
  );

  it("does not invent an answer on native abstention or a mismatched receipt", async () => {
    for (const result of [
      answer(""),
      answer("Expired", runId, 1n),
      answer("Old result", "other"),
    ]) {
      const { act, handlers, hint, requests } = await conversation("codex");
      handlers[op] = () => result;
      await act("request");
      await act("request");
      expect(hint()).toBeUndefined();
      expect(requests(op)).toHaveLength(1);
    }
  });

  it("hides an applicable answer while typing and remembers dismissal", async () => {
    const { act, hint, requests, edit } = await conversation("claude");
    await act("request");
    expect(hint()).toBe(suggestion);
    await edit("Mine");
    expect(hint()).toBeUndefined();
    await edit("");
    expect(hint()).toBe(suggestion);
    await act("dismiss");
    await act("request");
    expect(hint()).toBeUndefined();
    expect(requests(op)).toHaveLength(1);
  });

  it.each(["accept", "dismiss"] as const)(
    "keeps a handled turn quiet after %s and re-enabling predictions",
    async (action) => {
      const { act, hint, edit, dispatch, requests, state } = await conversation("codex");
      await act("request");
      await act(action);
      await edit("");
      await dispatch({ kind: "ui.showPredictions", enabled: false });
      await dispatch({ kind: "ui.showPredictions", enabled: true });
      await act("request");
      expect(requests(op)).toHaveLength(1);
      expect(predictionTarget({ ...state(), selectedEffort: "high" })).toBeUndefined();
      expect(hint()).toBeUndefined();
    }
  );

  it("restricts prediction and preferences to the local composer", () => {
    expect(() =>
      parseExternalAppIntent({ kind: "composer.prediction", action: "accept", target: "x" })
    ).toThrow();
    expect(() => parseExternalAppIntent({ kind: "ui.showPredictions", enabled: true })).toThrow();
  });

  it("keeps display preferences across a restart without storing pending messages", async () => {
    const { host, act, dispatch, state } = await conversation("codex");
    expect(hasPredictionRuntime(state())).toBe(true);
    await act("request");
    await act("accept");
    await dispatch({ kind: "ui.showPredictions", enabled: false });
    const restored = createObjectGraph(host);
    onTestFinished(() => restored.dispose());
    expect(restored.getState().acceptedPrediction).toBe(true);
    expect(restored.getState().showPredictions).toBe(false);
    expect(restored.getState().prediction).toBeUndefined();
    expect(state().composerDraft).toBe(suggestion);
  });

  it("never accepts a hint that expired while the view was asleep", async () => {
    const { act, state, hint } = await conversation("claude");
    await act("request");
    expect(hint()).toBe(suggestion);
    const later = Date.now() + 601000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(later);
    onTestFinished(() => clock.mockRestore());
    expect(hint()).toBeUndefined();
    await act("accept");
    expect(state().composerDraft).toBe("");
  });

  it("does not use the sibling session as context for an empty project", async () => {
    const { state, act } = await conversation("codex");
    await act("request");
    const s = state();
    expect(visiblePrediction(s)).toBeDefined();
    expect(predictionTarget({ ...s, activeSessionId: "" })).toBeUndefined();
    const empty = { ...s.sessions[0]!, id: "main", latestRun: undefined, eventCount: 0 };
    const project = { ...s, activeSessionId: empty.id, sessions: [empty, ...s.sessions] };
    expect(predictionTarget(project)).toBeUndefined();
    expect(visiblePrediction(project)).toBeUndefined();
  });

  it("keeps concurrent project side chat and parent suggestions in their own drafts", async () => {
    const { act, dispatch, graph, state, hint, handlers, requests, paused, reply } =
      await conversation("codex");
    const id = "companion";
    handlers[ClefOp.SESSION_FORK] = () =>
      toBinary(
        SessionSchema,
        create(SessionSchema, {
          ...parent,
          id,
          sideChat: true,
          parentSessionId: sessionId,
          latestRun: { sessionId: id, toolId: "codex", status: "done", runId, acceptedSeq: 1n },
        })
      );
    handlers[ClefOp.SESSION_LOAD_BLOCKS] = () => new Uint8Array();
    await dispatch({ kind: "sidechat.open" });
    const child = graph.sideChat?.(id);
    if (!child) throw new Error("Expected a side chat");
    const target = predictionTarget(child.getState());
    if (!target) throw new Error("Expected a completed child turn");
    const send = child.dispatcher.dispatch;
    paused.add(op);
    const main = act("request");
    const side = send({ kind: "composer.prediction", action: "request", target });
    await vi.waitFor(() => expect(requests(op)).toHaveLength(2));
    const bySession = new Map(
      requests(op).map(({ payload, reqId }) => [
        fromBinary(SessionPredictionRequestSchema, payload).sessionId,
        reqId,
      ])
    );
    reply(bySession.get(id)!, answer("Review the side chat."));
    await side;
    await send({ kind: "composer.prediction", action: "accept", target });
    reply(bySession.get(sessionId)!, answer());
    await main;
    expect(hint()).toBe(suggestion);
    expect(state().composerDraft).toBe("");
    await act("accept");
    expect(state().composerDraft).toBe(suggestion);
    expect(child.getState().composerDraft).toBe("Review the side chat.");
    expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });

  it("discards a late answer after typing", async () => {
    const { act, paused, requests, reply, state, hint, edit } = await conversation("codex");
    paused.add(op);
    const pending = act("request");
    await vi.waitFor(() => expect(requests(op)).toHaveLength(1));
    await edit("Mine");
    reply(requests(op)[0]!.reqId, answer());
    await pending;
    await act("accept");
    expect(hint()).toBeUndefined();
    expect(state().composerDraft).toBe("Mine");
  });

  it("revokes a pending request and never restores a late answer", async () => {
    const { act, paused, requests, reply, state, hint, host, dispatch } =
      await conversation("claude");
    paused.add(op);
    const pending = act("request");
    await vi.waitFor(() => expect(requests(op)).toHaveLength(1));
    paused.delete(op);
    await dispatch({ kind: "ui.showPredictions", enabled: false });
    expect(fromBinary(SessionPredictionRequestSchema, requests(op)[1]!.payload).cancel).toBe(true);
    reply(requests(op)[0]!.reqId, answer());
    await pending;
    expect(hint()).toBeUndefined();
    expect(state().prediction).toBeUndefined();
    expect(host.native.storage.getString("show-predictions")).toBe("false");
  });

  it("invalidates hints on changes to destination, attachments, state and runtime", async () => {
    const { act, state, update, hint } = await conversation("codex");
    await act("request");
    const s = state();
    for (const patch of [
      { activeProjectId: "elsewhere" },
      { activeSessionId: "other" },
      { selectedCli: "pi" },
      { selectedModel: "alt" },
      { selectedEffort: "alt" },
      { sessions: [{ ...s.sessions[0]!, revision: "rewritten" }] },
      { sessions: [{ ...s.sessions[0]!, goalVersion: 42 }] },
      {
        sessions: [
          { ...s.sessions[0]!, latestRun: { ...s.sessions[0]!.latestRun!, acceptedSeq: 9n } },
        ],
      },
      { composerRoleId: "reviewer" },
      { isStreaming: true },
      { composerSending: true },
      { composerAttachments: ["file"] },
      { ideEnabled: true },
      { connected: false, runtimeMode: "live" as const },
      { activeApprovalModalId: "one" },
      { sessionViewKey: "other" },
      { collaborationMode: "plan" as const },
    ])
      expect(visiblePrediction({ ...s, ...patch })).toBeUndefined();
    expect(hint()).toBe(suggestion);
    update("other", 8n);
    expect(hint()).toBeUndefined();
    await act("accept");
    expect(state().composerDraft).toBe("");
  });

  it("abstains on an unrelated final answer and rejects control, markup and command content", async () => {
    const { act, hint } = await conversation("pi", "Done.");
    await act("request");
    expect(hint()).toBeUndefined();
    for (const text of [
      "",
      "/run",
      "!shell",
      "test\ninjection",
      "test\u202Ehere",
      "a".repeat(241),
      "```code```",
    ])
      expect(plainSuggestion(text)).toBe("");
  });
});
