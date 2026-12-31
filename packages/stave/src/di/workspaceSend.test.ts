import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  fromBinary,
  GuardianPolicySchema,
  SendPromptRequestSchema,
  toBinary,
} from "@solir/protocol";
import { parent, sessionId, setup } from "../testSupport/continuity";
import { createObjectGraph } from "./objectGraph";
import { agentWorkspace, conversationAccess } from "../types/agentPermission";
import { initialMode } from "../state/initialSessionView";
import { savePanel } from "../state/panelStorage";
import { activeWorkspaceDir } from "../state/resourceTabs";
import { matchesWorkspace } from "../state/sessionView";
import { toolSession, terminalOwner, toolWorkspace } from "../state/toolWorkspace";

const project = {
  id: parent.projectId,
  dir: "/repo",
  name: "Project",
  mainSessionId: sessionId,
  branch: "main",
  isGitRepo: true,
};
const main = { ...parent, worktreePath: "", worktreeMode: "" };
const isolated = {
  ...parent,
  id: "copy",
  workspaceId: "copy",
  branch: "docs/quickstart",
  baselineRevision: "baseline",
};
const linked = { ...main, id: "second", workspaceId: isolated.id, worktreeMode: "linked" };
const original = { ...linked, id: "direct", workspaceId: main.id };

async function openWorkspace(id: string, toolId = "codex") {
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            clis: [{ id: toolId, found: true, enabled: true }],
            sessions: [main, isolated, linked, original].map((s) => ({ ...s, toolId })),
          })
        ),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  const select = (target: string) => env.dispatch({ kind: "session.select", sessionId: target });
  await select(id);
  const send = async () => {
    await env.dispatch({
      kind: "chat.send",
      idempotencyKey: "workspace-turn",
      sessionId: id,
      prompt: "Update the docs",
      cli: toolId,
    });
    return env
      .requests(ClefOp.SESSION_SEND)
      .map((r) => fromBinary(SendPromptRequestSchema, r.payload));
  };
  return { ...env, select, send };
}

describe("Workspace sends", () => {
  it.each([
    [main.id, "codex", project.dir],
    [isolated.id, "claude", isolated.worktreePath],
    [linked.id, "agy", isolated.worktreePath],
    [original.id, "codex", project.dir],
  ] as const)("sends from %s with %s without creating another checkout", async (id, cli, path) => {
    const { state, requests, send } = await openWorkspace(id, cli);
    const current = state();
    expect(current.composerMode).toBe("workspace");
    expect(activeWorkspaceDir(current)).toBe(path);
    expect(matchesWorkspace(current, project.id, "")).toBe(path === project.dir);
    const access = conversationAccess({
      cli,
      mode: current.composerMode,
      policy: current.guardianPolicy,
      localDraft: false,
      project: current.projects[0],
      session: current.sessions.find((item) => item.id === id),
      workspace: agentWorkspace(current),
    });
    expect(access).toMatchObject({
      context: "workspace",
      value: "ask",
      binding: { sessionId: id, scope: path },
    });
    const statusReads = requests(ClefOp.GIT_STATUS).length;
    expect(await send()).toMatchObject([
      {
        sessionId: id,
        toolId: cli,
        workspaceMode: "workspace",
        coordinationRevision: "",
        baselineMode: "",
        threadStarts: [],
      },
    ]);
    expect(requests(ClefOp.GIT_STATUS)).toHaveLength(statusReads);
    expect(state().composerReview).toBeNull();
  });

  it("restores a pinned chat with its own workspace even when another tab opens first", async () => {
    const env = await openWorkspace(linked.id);
    const key = env.state().sessionViewKey;
    await env.dispatch({ kind: "session.create" });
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
    expect(next.getState().backgroundViews.get(key)?.composerMode).toBe("workspace");
  });

  it.each(["read", "discuss"] as const)("preserves a chosen %s mode on return", async (mode) => {
    const { state, dispatch, select, send } = await openWorkspace(main.id);
    await dispatch({ kind: "composer.setMode", mode });
    await select(isolated.id);
    expect(state().composerMode).toBe("workspace");
    await select(main.id);
    expect(state().composerMode).toBe(mode);
    expect(await send()).toMatchObject([{ workspaceMode: mode }]);
  });

  it("keeps read-only when a permission reply targets an obsolete workspace", async () => {
    const { dispatch, state, paused, requests, update, reply } = await openWorkspace(original.id);
    await dispatch({ kind: "composer.setMode", mode: "read" });
    paused.add(ClefOp.GUARDIAN_SET_POLICY);
    const change = dispatch({
      kind: "governance.setAgentPermission",
      toolId: "codex",
      sessionId: original.id,
      mode: "auto",
      revision: 0,
      confirmFull: false,
    });
    await vi.waitFor(() => expect(requests(ClefOp.GUARDIAN_SET_POLICY)).toHaveLength(1));
    update("replaced");
    expect(agentWorkspace(state())).toBeUndefined();
    reply(
      requests(ClefOp.GUARDIAN_SET_POLICY)[0]!.reqId,
      toBinary(
        GuardianPolicySchema,
        create(GuardianPolicySchema, { revision: 1, agentModes: { "codex:direct": "auto" } })
      )
    );
    await change;
    expect(state().composerMode).toBe("read");
    expect(state().composerSending).toBe(false);
  });

  it("resolves the owning copy for files without sharing a live terminal", async () => {
    const { state } = await openWorkspace(linked.id);
    expect(toolSession(state())).toBe(isolated.id);
    expect(terminalOwner(state())).toBe("");
    expect(toolWorkspace(state())).toBeUndefined();
    const unavailable = {
      ...state(),
      sessions: state().sessions.filter((s) => s.id !== isolated.id),
    };
    expect(agentWorkspace(unavailable)).toBeUndefined();
    expect(toolSession(unavailable)).toBe("");
    expect(activeWorkspaceDir(unavailable)).toBe("");
  });

  it("never grants workspace mode to unrelated or remote conversations", async () => {
    const { state } = await openWorkspace(main.id);
    const current = state();
    const source = current.sessions.find((s) => s.id === main.id)!;
    for (const patch of [
      { parentSessionId: "parent" },
      { sideChat: true },
      { cli: "gemini" },
      { id: "ordinary" },
      { sshHostId: "remote" },
      { archived: true },
      { projectId: "other" },
      { clusterId: "remote" },
    ]) {
      const session = { ...source, ...patch };
      expect(initialMode(current, session)).not.toBe("workspace");
    }
  });

  it("does not turn a pending workspace request into a queue or steering grant", async () => {
    const { requests, dispatch, state } = await openWorkspace(main.id);
    const prompt = "Keep this draft";
    const follow = { sessionId, prompt, fromComposer: true, expectedRunId: "prior" };
    await dispatch({ kind: "composer.seedDraft", text: prompt });
    await dispatch({ kind: "session.steer", ...follow, idempotencyKey: "steer" });
    await dispatch({ kind: "session.queueUpsert", ...follow, mutation: "enqueue", itemId: "next" });
    expect(requests(ClefOp.SESSION_STEER)).toHaveLength(0);
    expect(requests(ClefOp.SESSION_QUEUE_UPSERT)).toHaveLength(0);
    expect(state().composerDraft).toBe(prompt);
  });
});
