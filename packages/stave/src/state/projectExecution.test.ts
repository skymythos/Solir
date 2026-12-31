import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  CoordinationSettingsRequestSchema,
  create,
  fromBinary,
  SendPromptRequestSchema,
  SessionGoalRequestSchema,
  SessionSchema,
  toBinary,
} from "@solir/protocol";
import { parent, sessionId, setup } from "../testSupport/continuity";
import { projectSettings } from "../testSupport/projectSettings";
import { projectWorkspaceLocation, projectWorkspaceRoot } from "../types/threadPanel";
import { automaticRevision, projectModePending } from "../types/projectExecution";

const { projectId, toolId } = parent;
const main = { ...parent, worktreeMode: "", worktreePath: "" };
const project = {
  id: projectId,
  dir: "/repo",
  name: "Project",
  mainSessionId: sessionId,
  isGitRepo: true,
};

async function desktop(initial: "workspace" | "propose" = "propose") {
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            clis: [{ id: toolId, found: true, enabled: true }],
            sessions: [main, { ...main, id: "child", parentSessionId: sessionId }],
          })
        ),
      [ClefOp.COORDINATION_SETTINGS]: () => projectSettings(projectId, "v1"),
      [ClefOp.SESSION_GOAL]: () => toBinary(SessionSchema, create(SessionSchema, main)),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  const { dispatch, requests } = env;
  const refresh = () => dispatch({ kind: "project.coordinationRefresh", projectId });
  const choose = (mode: "coordinate" | "propose" | "read" | "discuss") =>
    dispatch({ kind: "composer.setMode", mode });
  const submitted = () =>
    requests(ClefOp.SESSION_SEND).map((req) => fromBinary(SendPromptRequestSchema, req.payload));
  const send = (idempotencyKey: string, coordinationRevision?: string) =>
    dispatch({
      kind: "chat.send",
      idempotencyKey,
      sessionId,
      prompt: "Check this project",
      cli: toolId,
      coordinationRevision,
    });
  const settings = () => requests(ClefOp.COORDINATION_SETTINGS);
  if (initial === "propose") await choose("propose");
  return { ...env, refresh, choose, submitted, send, settings };
}

it("displays the linked thread location without giving the worker coordinator authority", async () => {
  const { state } = await desktop("workspace");
  const view = state();
  const original = view.sessions.find((s) => s.id === sessionId)!;
  const isolated = {
    ...original,
    id: "review",
    workspaceId: "review",
    worktreeMode: "worktree",
    worktreePath: "/work/review",
    branch: "docs/review",
  };
  const child = {
    ...original,
    id: "task",
    parentSessionId: sessionId,
    workspaceId: sessionId,
    worktreeMode: "linked",
    branch: "",
  };
  const location = (thread: typeof child) => ({
    ...view,
    activeSessionId: thread.id,
    sessions: [original, isolated, thread],
  });
  const other = { ...child, parentSessionId: isolated.id, workspaceId: isolated.id };
  expect(projectWorkspaceLocation(location(child))).toBe(original);
  expect(projectWorkspaceLocation(location(other))).toBe(isolated);
  expect(projectWorkspaceRoot(location(child))).toBeUndefined();
  expect(projectWorkspaceRoot(location(other))).toBeUndefined();
  for (const patch of [
    { parentSessionId: "unknown" },
    { workspaceId: isolated.id },
    { projectId: "foreign" },
    { sideChat: true },
    { sshHostId: "remote" },
    { archived: true },
    { clusterId: "external" },
    { worktreeMode: "" },
    { worktreePath: "/other" },
    { branch: "other" },
  ]) {
    expect(projectWorkspaceLocation(location({ ...child, ...patch }))).toBeUndefined();
  }
});

describe("Project execution in the main composer", () => {
  it("enables Automatic only after reading a local policy and binds the reviewed revision to send", async () => {
    const { state, refresh, send, submitted } = await desktop();
    expect(projectModePending(state())).toBe(true);
    expect(automaticRevision(state())).toBeUndefined();
    await refresh();
    expect(projectModePending(state())).toBe(false);
    expect(automaticRevision(state())).toBe("v1");
    await send("missing");
    await send("stale", "old");
    expect(submitted()).toEqual([]);
    await send("confirmed", "v1");
    expect(submitted()).toMatchObject([
      { workspaceMode: "coordinate", coordinationRevision: "v1", threadStarts: [] },
    ]);
  });

  it("waits for a versioned Manual receipt, then rejects a stale Automatic click", async () => {
    const { state, refresh, send, submitted, paused, reply, settings, choose } = await desktop();
    await refresh();
    paused.add(ClefOp.COORDINATION_SETTINGS);
    const saving = choose("propose");
    await choose("propose");
    expect(settings()).toHaveLength(2);
    expect(projectModePending(state())).toBe(true);
    const request = settings()[1]!;
    const update = fromBinary(CoordinationSettingsRequestSchema, request.payload);
    expect(update).toMatchObject({ projectId, expectedRevision: "v1", manual: true });
    expect(update.overrides).toBeUndefined();
    await send("during", "v1");
    reply(request.reqId, projectSettings(projectId, "v2", false, true));
    await saving;
    expect(state().composerMode).toBe("propose");
    await send("old", "v1");
    expect(submitted()).toEqual([]);
    await send("manual");
    expect(submitted()).toMatchObject([
      { workspaceMode: "propose", coordinationRevision: "", threadStarts: [] },
    ]);
  });

  it("keeps a manual draft through an inherited default change until the author chooses Automatic", async () => {
    const { state, dispatch, handlers, choose, settings, refresh } = await desktop();
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v1", true);
    await refresh();
    expect(state().composerMode).toBe("propose");
    await dispatch({ kind: "composer.seedDraft", text: "Review first" });
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v2");
    await refresh();
    expect(state().composerMode).toBe("propose");
    await choose("coordinate");
    expect(settings()).toHaveLength(2);
    expect(automaticRevision(state())).toBe("v2");
    expect(state().composerDraft).toBe("Review first");
  });

  it("preserves intentional read and discuss choices across a refresh and writes explicit false to exit inherited Manual", async () => {
    const { state, handlers, choose, settings, refresh } = await desktop();
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v1", true);
    for (const mode of ["read", "discuss"] as const) {
      await choose(mode);
      await refresh();
      expect(state().composerMode).toBe(mode);
    }
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v2", true, false);
    await choose("coordinate");
    expect(fromBinary(CoordinationSettingsRequestSchema, settings().at(-1)!.payload)).toMatchObject(
      { manual: false, projectId, expectedRevision: "v1" }
    );
    expect(automaticRevision(state())).toBe("v2");
  });

  it("prevents a late mode receipt from changing a child conversation", async () => {
    const { state, dispatch, refresh, paused, choose, settings, reply } = await desktop();
    await refresh();
    paused.add(ClefOp.COORDINATION_SETTINGS);
    const changing = choose("propose");
    const request = settings().at(-1)!;
    await dispatch({ kind: "session.select", sessionId: "child" });
    reply(request.reqId, projectSettings(projectId, "v2", false, true));
    await changing;
    expect(state().composerMode).toBe("read");
    expect(state().activeSessionId).toBe("child");
    await dispatch({ kind: "session.select", sessionId });
    expect(state().composerMode).toBe("propose");
  });

  it("drops an automatic grant after a failed refresh and recovers on a fresh reply", async () => {
    const { handlers, state, refresh, choose, settings } = await desktop();
    await refresh();
    handlers[ClefOp.COORDINATION_SETTINGS] = () => new Uint8Array();
    await refresh();
    await choose("coordinate");
    expect(settings()).toHaveLength(2);
    expect(automaticRevision(state())).toBeUndefined();
    expect(state().composerMode).toBe("propose");
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v2");
    await refresh();
    expect(automaticRevision(state())).toBe("v2");
  });

  it("routes a manual project through suggestions and restores its workspace after a safe draft", async () => {
    const { state, dispatch, handlers, refresh, send, submitted } = await desktop("workspace");
    await refresh();
    expect(state().composerMode).toBe("workspace");
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v2", false, true);
    await refresh();
    expect(state().composerMode).toBe("propose");
    await send("manual");
    expect(submitted()).toMatchObject([{ workspaceMode: "propose", coordinationRevision: "" }]);
    await dispatch({ kind: "composer.seedDraft", text: "Review first" });
    await dispatch({ kind: "session.select", sessionId: "child" });
    expect(state().workspaceSuggestions).toBeUndefined();
    await dispatch({ kind: "session.select", sessionId });
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v3");
    await refresh();
    expect(state().composerMode).toBe("propose");
    expect(state().composerDraft).toBe("Review first");
    await dispatch({
      kind: "composer.references",
      viewKey: state().sessionViewKey,
      nonce: state().composerDraftNonce,
      references: [],
      text: "",
    });
    expect(state().composerMode).toBe("workspace");
    expect(state().workspaceSuggestions).toBeUndefined();
  });

  it("requires suggestions on a failed initial workspace read and recovers from a fresh receipt", async () => {
    const { state, handlers, refresh } = await desktop("workspace");
    expect(projectModePending(state())).toBe(true);
    handlers[ClefOp.COORDINATION_SETTINGS] = () => new Uint8Array();
    await refresh();
    expect(state().composerMode).toBe("propose");
    handlers[ClefOp.COORDINATION_SETTINGS] = () => projectSettings(projectId, "v2");
    await refresh();
    expect(state().composerMode).toBe("workspace");
  });

  it("keeps Goal on its own execution path without silently granting automatic dispatch", async () => {
    const { state, refresh, dispatch, requests, submitted } = await desktop("workspace");
    await refresh();
    await dispatch({ kind: "composer.toggleMcp", name: "mounted" });
    await dispatch({ kind: "session.goal", action: "show", sheet: "set" });
    await dispatch({
      kind: "session.goal",
      action: "set",
      objective: "Review the tests",
      budget: 50000,
      version: 0,
    });
    const request = requests(ClefOp.SESSION_GOAL)[0]!;
    expect(fromBinary(SessionGoalRequestSchema, request.payload).target).toMatchObject({
      workspaceMode: "propose",
      mountedMcps: [],
    });
    expect(submitted()).toHaveLength(0);
    expect(state().composerMode).toBe("workspace");
  });
});
