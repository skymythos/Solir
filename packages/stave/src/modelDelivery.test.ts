import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  fromBinary,
  SendPromptRequestSchema,
  SessionSchema,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "./di/objectGraph";
import type { IntentDispatcher } from "./intents";
import { branch, parent, sessionId, setup } from "./testSupport/continuity";
import { restoreDraft } from "./state/draftStorage";
import { savePanel } from "./state/panelStorage";

function bootstrap(models = ["original", "next"], enabled = true) {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      sessions: [{ ...parent, model: "original", effort: "low" }],
      projects: [{ id: "project", dir: "/tmp/host" }],
      clis: [
        { id: "claude", found: false, enabled: false },
        { id: "codex", found: true, enabled, models, effortLevels: ["low", "high"] },
      ],
    })
  );
}

function start() {
  return setup({ [ClefOp.SESSION_BOOTSTRAP]: () => bootstrap() });
}

const chosen = { selectedCli: "codex", selectedModel: "next", selectedEffort: "high" };
const quick = { kind: "session.create" } as const;

async function compose({ dispatch }: IntentDispatcher) {
  await dispatch({ kind: "composer.seedDraft", text: "unsent" });
  await dispatch({ kind: "nav.setModel", model: "next" });
  await dispatch({ kind: "nav.setEffort", effort: "high" });
}

describe("Draft model continuity", () => {
  it("keeps a restored side draft and its pair separate from the parent", async ({
    onTestFinished,
  }) => {
    const env = await start();
    await env.dispatch({ kind: "sidechat.open" });
    const child = env.graph.sideChat?.("child-1");
    if (!child) throw new Error("Missing side chat");
    await compose(child.dispatcher);
    env.graph.dispose();
    const boot = fromBinary(BootstrapResponseSchema, bootstrap());
    boot.sessions.push(
      create(SessionSchema, {
        id: "child-1",
        projectId: parent.projectId,
        parentSessionId: sessionId,
        toolId: "codex",
        sideChat: true,
      })
    );
    env.handlers[ClefOp.SESSION_BOOTSTRAP] = () => toBinary(BootstrapResponseSchema, boot);
    const next = createObjectGraph(env.host);
    onTestFinished(() => next.dispose());
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    await next.dispatcher.dispatch({ kind: "sidechat.open", targetId: "child-1" });
    expect(next.sideChat?.("child-1")?.getState()).toMatchObject({
      ...chosen,
      composerDraft: "unsent",
    });
    expect(next.getState()).toMatchObject({
      selectedModel: "original",
      selectedEffort: "low",
      composerDraft: "",
    });
    expect(env.forks()).toHaveLength(1);
    expect(env.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });
  it("preserves a dormant quick draft when another conversation opens first", async ({
    onTestFinished,
  }) => {
    const env = await start();
    await env.dispatch(quick);
    await compose(env);
    await env.dispatch({ kind: "session.select", sessionId });
    env.graph.dispose();
    const next = createObjectGraph(env.host);
    onTestFinished(() => next.dispose());
    const { dispatch } = next.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    expect(next.getState()).toMatchObject({
      activeSessionId: sessionId,
      selectedModel: "original",
      composerDraft: "",
    });
    await dispatch(quick);
    expect(next.getState()).toMatchObject({
      ...chosen,
      activeSessionId: "",
      composerDraft: "unsent",
    });
    expect(env.requests(ClefOp.SESSION_CREATE)).toHaveLength(0);
  });

  it("does not retarget an unfinished command when its runtime is disabled on reconnect", async ({
    onTestFinished,
  }) => {
    const env = await start();
    onTestFinished(() => env.graph.dispose());
    await compose(env);
    await env.dispatch({ kind: "composer.seedDraft", text: "/side question" });
    env.handlers[ClefOp.SESSION_BOOTSTRAP] = () => bootstrap(undefined, false);
    await env.dispatch({ kind: "session.bootstrap" });
    await env.dispatch({ kind: "sidechat.open", prompt: "question" });
    expect(env.state()).toMatchObject({ ...chosen, composerDraft: "/side question" });
    expect(env.forks()).toHaveLength(0);
    expect(env.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });

  it("keeps the source draft when the model disappears during a fork", async ({
    onTestFinished,
  }) => {
    const env = await start();
    onTestFinished(() => env.graph.dispose());
    await compose(env);
    await env.dispatch({ kind: "composer.seedDraft", text: "/side question" });
    env.paused.add(ClefOp.SESSION_FORK);
    const opening = env.dispatch({ kind: "sidechat.open", prompt: "question" });
    const request = env.requests(ClefOp.SESSION_FORK)[0];
    const fork = env.forks()[0];
    if (!request || !fork) throw new Error("Missing fork request");
    env.handlers[ClefOp.SESSION_BOOTSTRAP] = () => bootstrap(["original"]);
    await env.dispatch({ kind: "session.bootstrap" });
    env.reply(request.reqId, branch(fork, "delayed"));
    await opening;
    expect(env.state()).toMatchObject({
      ...chosen,
      composerDraft: "/side question",
      composerSending: false,
    });
    expect(env.forks()).toHaveLength(1);
    expect(env.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });

  it("restores the pair changed after typing and removes it with the draft", async ({
    onTestFinished,
  }) => {
    const env = await start();
    const prefs = { storage: env.host.native.storage, windowId: "main" };
    const key = env.state().sessionViewKey;
    await compose(env);
    env.graph.dispose();
    expect(restoreDraft({ ...prefs, windowId: "other" }, key)).toBeUndefined();
    expect(restoreDraft(prefs, key, "claude")).toMatchObject({ composerDraft: "unsent" });
    expect(restoreDraft(prefs, key, "claude")).not.toHaveProperty("selectedModel");
    const next = createObjectGraph(env.host);
    onTestFinished(() => next.dispose());
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(next.getState()).toMatchObject({ ...chosen, composerDraft: "unsent" });
    expect(env.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
    await next.dispatcher.dispatch({
      kind: "chat.send",
      sessionId,
      prompt: "unsent",
      cli: "codex",
      idempotencyKey: "restored",
    });
    expect(
      env.requests(ClefOp.SESSION_SEND).map((r) => fromBinary(SendPromptRequestSchema, r.payload))
    ).toMatchObject([{ sessionId, toolId: "codex", model: "next", effort: "high" }]);
    expect(restoreDraft(prefs, key)).toBeUndefined();
  });

  it("does not replace a withdrawn choice with a valid but unselected model", async ({
    onTestFinished,
  }) => {
    const env = await start();
    await compose(env);
    env.graph.dispose();
    env.handlers[ClefOp.SESSION_BOOTSTRAP] = () => bootstrap(["original"]);
    const next = createObjectGraph(env.host);
    onTestFinished(() => next.dispose());
    const { dispatch } = next.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "sidechat.open" });
    expect(env.forks()).toHaveLength(1);
    await dispatch({ kind: "composer.seedDraft", text: "/side question" });
    await dispatch({ kind: "sidechat.open", prompt: "question" });
    expect(env.forks()).toHaveLength(1);
    await dispatch({
      kind: "chat.send",
      cli: "codex",
      sessionId,
      prompt: "question",
      idempotencyKey: "stale",
    });
    expect(next.getState()).toMatchObject({ ...chosen, composerDraft: "/side question" });
    expect(env.requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  });

  it("uses a ready tool for New Chat and restores an unsent quick draft on reload and reconnect", async ({
    onTestFinished,
  }) => {
    const env = await start();
    await env.dispatch(quick);
    expect(env.state()).toMatchObject({ activeSessionId: "", selectedCli: "codex" });
    await compose(env);
    env.graph.dispose();
    const next = createObjectGraph(env.host);
    onTestFinished(() => next.dispose());
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(next.getState()).toMatchObject({
      ...chosen,
      activeSessionId: "",
      composerDraft: "unsent",
    });
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(next.getState()).toMatchObject({
      ...chosen,
      activeSessionId: "",
      composerDraft: "unsent",
    });
    expect(env.requests(ClefOp.SESSION_CREATE)).toHaveLength(0);
  });

  it("loads a pinned background draft before saving a restored panel", async ({
    onTestFinished,
  }) => {
    const env = await start();
    await compose(env);
    const key = env.state().sessionViewKey;
    await env.dispatch(quick);
    savePanel({ storage: env.host.native.storage, windowId: "main" }, key, {
      workspaceTabs: [{ id: "changes", kind: "diff", title: "Changes", order: 0, pinned: true }],
      activeWorkspaceTabId: "changes",
      workspaceLayoutMode: "split",
      summaryOpen: false,
    });
    env.graph.dispose();
    const next = createObjectGraph(env.host);
    onTestFinished(() => next.dispose());
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(next.getState().backgroundViews.get(key)).toMatchObject({
      ...chosen,
      composerDraft: "unsent",
    });
    await next.dispatcher.dispatch({ kind: "session.select", sessionId });
    expect(next.getState()).toMatchObject({ ...chosen, composerDraft: "unsent" });
  });

  it("keeps legacy content but ignores incomplete or malformed selection data", async ({
    onTestFinished,
  }) => {
    const env = await start();
    onTestFinished(() => env.graph.dispose());
    const prefs = { storage: env.host.native.storage, windowId: "main" };
    const key = env.state().sessionViewKey;
    const content = { composerDraft: "keep", draftCreationKey: "" };
    for (const selection of [
      undefined,
      { cli: "codex", effort: "low" },
      { cli: "codex", model: "--invalid", effort: "" },
    ]) {
      prefs.storage.setString("solir.draft:main:" + key, JSON.stringify({ ...content, selection }));
      const restored = restoreDraft(prefs, key);
      expect(restored).toMatchObject(content);
      expect(restored).not.toHaveProperty("selectedCli");
    }
  });
});
