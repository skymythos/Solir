import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  CoordinationSettingsRequestSchema,
  ProjectConfigResponseSchema,
  CoordinationSettingsResponseSchema,
  create,
  fromBinary,
  toBinary,
} from "@solir/protocol";
import { refreshProjectConfigQuiet } from "./controllers/workspaceOpsController";
import { ClefRpcError } from "./clef/errors";
import { coordinationHandlers } from "./di/coordinationSettings";
import { parseExternalAppIntent, parseIntentAtBoundary } from "./intents";
import { workbenchTest } from "./testSupport/workbenchTest";

const values = { suggestions: 4, starts: 2, concurrency: 6, waves: 5, repairs: 2 };
const ceiling = { suggestions: 8, starts: 8, concurrency: 12, waves: 10, repairs: 4 };
const save = {
  kind: "project.coordinationSave",
  projectId: "project",
  expectedRevision: "v1",
  overrides: { repairs: 0 },
} as const;
const manual = {
  kind: "project.coordinationMode",
  projectId: "project",
  expectedRevision: "v1",
  mode: "manual",
} as const;
const resolve = {
  kind: "project.coordinationResolve",
  projectId: "project",
  inspectionId: "work",
  confirmedStopped: true,
} as const;

function snapshot(projectId = "project", revision = "v1") {
  return create(CoordinationSettingsResponseSchema, {
    projectId,
    revision,
    inherited: values,
    effective: values,
    ceiling,
  });
}

const modeSnapshot = (revision: string, selected?: boolean) => ({
  ...snapshot("project", revision),
  manual: selected,
  inheritedManual: false,
  overrides: { repairs: 0 },
  effective: { ...values, repairs: 0 },
});

function setup() {
  const env = workbenchTest("test.go");
  env.store.setState({ activeTab: "settings", settingsSection: "projects" });
  const handlers = coordinationHandlers(env.ctx);
  const refresh = (projectId = "project") =>
    handlers["project.coordinationRefresh"]({ kind: "project.coordinationRefresh", projectId });
  return {
    ...env,
    refresh,
    save: handlers["project.coordinationSave"],
    mode: handlers["project.coordinationMode"],
    resolve: handlers["project.coordinationResolve"],
    state: env.store.getState,
  };
}

describe("Project coordination settings", () => {
  it("keeps settings and recovery local and rejects malformed scopes and limits", () => {
    for (const intent of [
      manual,
      save,
      resolve,
      { kind: "project.coordinationRefresh", projectId: "" },
    ])
      expect(() => parseExternalAppIntent(intent)).toThrow();
    for (const overrides of [{ starts: 0 }, { waves: 1.5 }, { repairs: -1 }, { concurrency: 0 }])
      expect(parseIntentAtBoundary({ ...save, overrides }).ok).toBe(false);
    expect(parseIntentAtBoundary({ ...save, projectId: " " }).ok).toBe(false);
    expect(parseIntentAtBoundary({ ...resolve, projectId: "" }).ok).toBe(false);
    expect(parseIntentAtBoundary(manual).ok).toBe(true);
    expect(parseIntentAtBoundary({ ...manual, expectedRevision: " " }).ok).toBe(false);
    expect(parseIntentAtBoundary({ ...manual, projectId: " project" }).ok).toBe(false);
    expect(parseIntentAtBoundary({ ...manual, overrides: {} })).toStrictEqual({
      ok: true,
      intent: manual,
    });
    expect(parseIntentAtBoundary(save).ok).toBe(true);
    expect(parseIntentAtBoundary({ ...save, projectId: "", overrides: {} }).ok).toBe(true);
  });

  it("distinguishes reads, zero repairs and resetting overrides over the wire", () => {
    const schema = CoordinationSettingsRequestSchema;
    const bytes = (overrides?: { repairs?: number }) =>
      toBinary(schema, create(schema, { projectId: "project", overrides }));
    expect(fromBinary(schema, bytes()).overrides).toBeUndefined();
    expect(fromBinary(schema, bytes({})).overrides).toBeDefined();
    expect(fromBinary(schema, bytes({})).overrides?.repairs).toBeUndefined();
    expect(fromBinary(schema, bytes({ repairs: 0 })).overrides?.repairs).toBe(0);
  });

  it("sends distinct versioned requests for Manual, explicit Automatic and inheritance", async () => {
    const env = setup();
    env.call
      .mockResolvedValueOnce(modeSnapshot("v1"))
      .mockResolvedValueOnce(modeSnapshot("v2", true))
      .mockResolvedValueOnce(modeSnapshot("v3", false))
      .mockResolvedValueOnce(modeSnapshot("v4"));
    await env.refresh();
    await env.mode({ ...manual, expectedRevision: "old" });
    const pending = env.mode(manual);
    await env.mode(manual);
    await pending;
    await env.mode({ ...manual, mode: "automatic", expectedRevision: "v2" });
    await env.mode({ ...manual, mode: "inherit", expectedRevision: "v3" });
    expect(env.call.mock.calls.map(([request]) => request.reqInit)).toStrictEqual([
      { projectId: "project" },
      { projectId: "project", expectedRevision: "v1", manual: true },
      { projectId: "project", expectedRevision: "v2", manual: false },
      { projectId: "project", expectedRevision: "v3", inheritMode: true },
    ]);
    expect(env.state().coordinationSettings?.manual).toBeUndefined();
    expect(env.state().coordinationSettings?.effective.repairs).toBe(0);
  });

  it("keeps numeric settings usable with an older daemon and avoids pretending a mode was saved", async () => {
    const env = setup();
    env.call.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot("project", "v2"));
    await env.refresh();
    await env.mode(manual);
    expect(env.call).toHaveBeenCalledTimes(1);
    await env.save(save);
    expect(env.state().coordinationSettings?.revision).toBe("v2");
  });

  it.each([
    { revision: "v1", inheritedManual: false, manual: true },
    { revision: "v2", inheritedManual: false, manual: false },
    { revision: "v2", manual: true },
    { revision: "v2", inheritedManual: false, manual: true, projectId: "other" },
  ])("rejects a missing, stale or mismatched mode receipt %j", async (invalid) => {
    const env = setup();
    env.call
      .mockResolvedValueOnce({ ...snapshot(), inheritedManual: false })
      .mockResolvedValueOnce({ ...snapshot(), ...invalid });
    await env.refresh();
    await env.mode(manual);
    await env.mode(manual);
    expect(env.call).toHaveBeenCalledTimes(2);
    expect(env.state().coordinationRequest).toMatchObject({ status: "failed", action: "mode" });
    expect(env.state().coordinationSettings?.revision).toBe("v1");
  });

  it("never queries remote projects, offline sessions or paired clients", async () => {
    const env = setup();
    const { projects, capabilities } = env.state();
    env.store.setState({ projects: projects.map((p) => ({ ...p, sshHostId: "remote" })) });
    await env.refresh();
    env.store.setState({ projects, connected: false });
    await env.refresh();
    env.store.setState({
      connected: true,
      capabilities: { ...capabilities, supportsLocalPty: false },
    });
    await env.refresh();
    await env.refresh("");
    expect(env.call).not.toHaveBeenCalled();
  });

  it("coalesces identical reads and ignores replies after the active project changes", async () => {
    const env = setup();
    const replies: ((reply: unknown) => void)[] = [];
    env.call.mockImplementation(() => new Promise((accept) => replies.push(accept)));
    const pending = env.refresh();
    await env.refresh();
    expect(env.call).toHaveBeenCalledTimes(1);
    env.store.setState({
      activeProjectId: "other",
      projects: [{ ...env.state().projects[0]!, id: "other" }],
    });
    const latest = env.refresh("other");
    replies[1]?.(snapshot("other", "v2"));
    await latest;
    replies[0]?.(snapshot());
    await pending;
    expect(env.state().coordinationSettings).toMatchObject({ projectId: "other", revision: "v2" });
  });

  it("keeps an authoritative snapshot when the response is partial or belongs to another project", async () => {
    const env = setup();
    env.call.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(snapshot("other"));
    await env.refresh();
    await env.refresh();
    expect(env.state().coordinationRequest?.status).toBe("failed");
    env.call.mockResolvedValueOnce({ ...snapshot("project", "v2"), inherited: { repairs: 0 } });
    await env.refresh();
    expect(env.state().coordinationRequest?.status).toBe("failed");
    expect(env.state().coordinationSettings?.revision).toBe("v1");
  });

  it("requires the current revision, actual ceilings and the settings screen", async () => {
    const env = setup();
    env.call.mockResolvedValueOnce(snapshot());
    await env.refresh();
    await env.save({ ...save, expectedRevision: "old" });
    await env.save({ ...save, overrides: { repairs: 5 } });
    env.store.setState({ activeTab: "chat" });
    await env.save(save);
    expect(env.call).toHaveBeenCalledTimes(1);
  });

  it("stops at a conflict, retains prior values and requires reload before a new write", async () => {
    const env = setup();
    env.call
      .mockResolvedValueOnce(snapshot())
      .mockRejectedValueOnce(new ClefRpcError({ reason: "COORDINATION_REVISION_CHANGED" }));
    await env.refresh();
    const operation = env.save(save);
    await env.save(save);
    await operation;
    await env.save(save);
    expect(env.call).toHaveBeenCalledTimes(2);
    expect(env.state().coordinationRequest).toMatchObject({ status: "failed", conflict: true });
    expect(env.state().coordinationSettings?.effective.repairs).toBe(2);
    env.call
      .mockResolvedValueOnce(snapshot("project", "v2"))
      .mockResolvedValueOnce(snapshot("project", "v3"));
    await env.refresh();
    await env.save({ ...save, expectedRevision: "v2", overrides: {} });
    expect(env.call.mock.calls.at(-1)?.[0]).toMatchObject({
      op: ClefOp.COORDINATION_SETTINGS,
      reqInit: { projectId: "project", expectedRevision: "v2", overrides: {} },
    });
    expect(env.state().coordinationSettings?.revision).toBe("v3");
  });

  it("reloads inherited settings from Clef after changing the global policy", async () => {
    const env = setup();
    env.call
      .mockResolvedValueOnce(snapshot(""))
      .mockResolvedValueOnce(snapshot("", "g2"))
      .mockResolvedValueOnce(snapshot("project", "p3"));
    await env.refresh("");
    await env.save({ ...save, projectId: "" });
    expect(env.call.mock.calls[1]?.[0].reqInit).toMatchObject({
      projectId: "",
      expectedRevision: "v1",
      overrides: { repairs: 0 },
    });
    expect(env.call.mock.calls[2]?.[0].reqInit.overrides).toBeUndefined();
    expect(env.state().coordinationDefaults?.revision).toBe("g2");
    expect(env.state().coordinationSettings?.revision).toBe("p3");
  });

  it("requires confirmation against the held ID and never replays an uncertain resolution", async () => {
    const env = setup();
    const held = create(CoordinationSettingsResponseSchema, {
      projectId: "project",
      revision: "v1",
      inherited: values,
      effective: values,
      ceiling,
      active: 1,
      inspections: [{ id: "work", sessionId: "main", threadIds: ["copy"], stopRequired: true }],
    });
    env.call.mockResolvedValueOnce(held).mockRejectedValueOnce(new Error("transport lost"));
    await env.refresh();
    await env.resolve({ ...resolve, confirmedStopped: false });
    await env.resolve({ ...resolve, inspectionId: "other" });
    expect(env.call).toHaveBeenCalledTimes(1);
    await env.resolve(resolve);
    await env.resolve(resolve);
    expect(env.call).toHaveBeenCalledTimes(2);
    expect(env.call.mock.calls[1]?.[0]).toMatchObject({
      op: ClefOp.COORDINATION_RESOLVE,
      reqInit: { projectId: "project", inspectionId: "work", confirmedStopped: true },
    });
    expect(env.state().coordinationSettings?.active).toBe(1);
    expect(env.state().coordinationRequest?.status).toBe("failed");
    env.call.mockResolvedValueOnce(snapshot());
    await env.refresh();
    await env.resolve(resolve);
    expect(env.call).toHaveBeenCalledTimes(3);
    expect(env.state().coordinationSettings?.inspections).toEqual([]);
  });
});

describe("Verification receipts", () => {
  it("forgets the offer on refresh, ignores older replies and requires an exact current request", async () => {
    const { ctx, store, call } = workbenchTest("main.go");
    const projectId = "project";
    const proof = {
      verificationRunId: "verified",
      commit: "proposal",
      branch: "candidate",
      targetBranch: "target",
      files: ["main.go"],
      check: "verify",
    };
    const child = store.getState().sessions[0]!;
    store.setState({
      activeSessionId: "main",
      sessions: [{ ...child, id: "main", verifiedChange: proof }],
    });
    const reply = (verifiedCommit: string, verificationRunId = proof.verificationRunId) =>
      create(ProjectConfigResponseSchema, {
        projectId,
        found: true,
        verificationRunId,
        verifiedCommit,
      });
    const load = () => refreshProjectConfigQuiet(ctx, projectId);
    const current = () => store.getState().projectConfig?.verifiedCommit;
    call.mockResolvedValueOnce(reply(proof.commit));
    await load();
    expect(current()).toBe(proof.commit);
    expect(call.mock.calls[0]?.[0]).toMatchObject({
      op: ClefOp.PROJECT_CONFIG_GET,
      reqInit: { projectId, verificationRunId: proof.verificationRunId },
    });
    const replies: ((reply: unknown) => void)[] = [];
    call
      .mockImplementationOnce(() => new Promise((accept) => replies.push(accept)))
      .mockResolvedValueOnce(reply(""));
    const pending = load();
    expect(current()).toBe("");
    await load();
    replies[0]?.(reply(proof.commit));
    await pending;
    expect(current()).toBe("");
    call.mockResolvedValueOnce(reply(proof.commit, "stale"));
    await load();
    expect(current()).toBe("");
    call.mockResolvedValueOnce(reply(proof.commit)).mockRejectedValueOnce(new Error("offline"));
    await load();
    expect(current()).toBe(proof.commit);
    await load();
    expect(current()).toBe("");
  });
  it("requires the reviewed run at the merge boundary", () => {
    const confirm = {
      kind: "session.mergeVerified",
      sessionId: "main",
      commit: "commit",
      verificationRunId: "review",
    } as const;
    expect(parseIntentAtBoundary(confirm).ok).toBe(true);
    expect(parseIntentAtBoundary({ ...confirm, verificationRunId: " " }).ok).toBe(false);
    expect(() => parseExternalAppIntent(confirm)).toThrow();
  });
});
