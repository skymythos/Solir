import { expect, it } from "vite-plus/test";
import {
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListProjectArtifactsResponseSchema,
  ProjectMemoryResponseSchema,
  ProjectSchema,
  ReadProjectArtifactResponseSchema,
  RpcResponseSchema,
  SetProjectMemoryRequestSchema,
  toBinary,
} from "@solir/protocol";
import { parseExternalAppIntent, parseIntentAtBoundary } from "./index";
import { setup } from "./testSupport/continuity";

function snapshot(content: string, revision: string) {
  return toBinary(
    ProjectMemoryResponseSchema,
    create(ProjectMemoryResponseSchema, { content, revision, updatedAt: "2026-01-02" })
  );
}

it("binds a save to the requested project and revision without altering a second project", async () => {
  const { dispatch, state, requests } = await setup({
    [ClefOp.PROJECT_MEMORY_GET]: () => snapshot("original", "one"),
    [ClefOp.PROJECT_MEMORY_SET]: () => snapshot("confirmed", "two"),
  });
  await dispatch({ kind: "project.loadMemory", projectId: "second" });
  const other = state().projectMemoryByProjectId.second;
  await dispatch({
    kind: "project.saveMemory",
    projectId: "  first ",
    content: " draft ",
    expectedRevision: " one ",
  });
  const sends = requests(ClefOp.PROJECT_MEMORY_SET);
  expect(sends).toHaveLength(1);
  expect(fromBinary(SetProjectMemoryRequestSchema, sends[0]!.payload)).toMatchObject({
    projectId: "first",
    content: " draft ",
    expectedRevision: "one",
  });
  expect(state().projectMemoryByProjectId.first).toMatchObject({
    content: "confirmed",
    revision: "two",
    loading: false,
    saving: false,
    error: null,
  });
  expect(state().projectMemoryByProjectId.second).toBe(other);
  await dispatch({ kind: "project.saveMemory", projectId: " ", content: "bad" });
  expect(requests(ClefOp.PROJECT_MEMORY_SET)).toHaveLength(1);
});

it("keeps the last confirmed memory and clears only the pending save on revision conflict", async () => {
  const { dispatch, state, requests, paused, emit } = await setup({
    [ClefOp.PROJECT_MEMORY_GET]: () => snapshot("confirmed", "one"),
  });
  await dispatch({ kind: "project.loadMemory", projectId: "first" });
  paused.add(ClefOp.PROJECT_MEMORY_SET);
  const saving = dispatch({
    kind: "project.saveMemory",
    projectId: "first",
    content: "edited",
    expectedRevision: "one",
  });
  expect(state().projectMemoryByProjectId.first?.saving).toBe(true);
  const [request] = requests(ClefOp.PROJECT_MEMORY_SET);
  emit(
    encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
      reqId: request!.reqId,
      ok: false,
      error: { reason: "conflict", detail: "stale revision" },
    })
  );
  await saving;
  expect(state().projectMemoryByProjectId.first).toMatchObject({
    content: "confirmed",
    revision: "one",
    saving: false,
    error: "stale revision",
  });
});

it("preserves external field errors and update-only reconsent", () => {
  expect(() =>
    parseExternalAppIntent({ kind: "session.revert", sessionId: "s", upToSeq: Infinity })
  ).toThrow(/session.revert.*upToSeq/);
  expect(() => parseExternalAppIntent({ kind: "tools.checkUpdates", toolIds: ["git", 1] })).toThrow(
    /tools.checkUpdates.*toolIds/
  );
  const fields = { pluginId: " plugin ", consentFingerprint: " approved " };
  const install = parseIntentAtBoundary({ kind: "plugins.install", ...fields });
  expect(install).toMatchObject({
    ok: true,
    intent: { kind: "plugins.install", pluginId: "plugin", consentFingerprint: "approved" },
  });
  expect(install).not.toHaveProperty("intent.reconsentApproved");
  expect(
    parseIntentAtBoundary({ kind: "plugins.update", ...fields, reconsentApproved: true })
  ).toMatchObject({ ok: true, intent: { kind: "plugins.update", reconsentApproved: true } });
});

function artifactResult(content: string, path = "report.md") {
  return toBinary(
    ReadProjectArtifactResponseSchema,
    create(ReadProjectArtifactResponseSchema, {
      content,
      projectId: "project",
      artifact: { path, revision: "current" },
    })
  );
}

it("does not let a previous preview replace a reopened artifact with the same path", async () => {
  const { dispatch, state, paused, requests, reply } = await setup();
  paused.add(ClefOp.PROJECT_ARTIFACT_READ);
  const read = (projectId: string) =>
    dispatch({ kind: "project.readArtifact", projectId, path: "report.md" });
  await read("unrelated");
  const first = read("project");
  await dispatch({ kind: "project.clearSelectedArtifact" });
  expect(state()).toMatchObject({ selectedArtifactPath: null, selectedArtifactLoading: false });
  const second = read("project");
  const reads = requests(ClefOp.PROJECT_ARTIFACT_READ);
  expect(reads).toHaveLength(2);
  reply(reads[1]!.reqId, artifactResult("new"));
  await second;
  reply(reads[0]!.reqId, artifactResult("old"));
  await first;
  expect(state().selectedArtifactContent).toBe("new");
  expect(state().selectedArtifactLoading).toBe(false);
});

it("requires an explicit private workspace without any supplied roots", () => {
  const request = {
    kind: "project.create",
    name: "Safari",
    dir: "",
    managedWorkspace: true,
    initialGoal: " Ask first ",
    coordinatorCli: "claude",
  } as const;
  expect(parseIntentAtBoundary(request)).toMatchObject({
    ok: true,
    intent: { initialGoal: "Ask first" },
  });
  expect(parseIntentAtBoundary({ ...request, dir: "/repo" })).toEqual({ ok: false });
  expect(parseIntentAtBoundary({ ...request, dirs: ["/repo"] })).toEqual({ ok: false });
  expect(parseIntentAtBoundary({ ...request, managedWorkspace: false })).toEqual({ ok: false });
});

it("requires an absent revision on the first save", async () => {
  const { dispatch, requests } = await setup({
    [ClefOp.PROJECT_MEMORY_SET]: () => snapshot("confirmed", "one"),
  });
  await dispatch({ kind: "project.saveMemory", projectId: "project", content: "confirmed" });
  const [request] = requests(ClefOp.PROJECT_MEMORY_SET);
  expect(fromBinary(SetProjectMemoryRequestSchema, request!.payload).expectedRevision).toBe(
    "absent"
  );
});

it("keeps a late successful creation in the list without taking over a reopened dialog", async () => {
  const { dispatch, state, paused, requests, reply } = await setup();
  paused.add(ClefOp.PROJECT_CREATE);
  const dialog = (open: boolean) => dispatch({ kind: "ui.setNewProjectDialog", open });
  await dialog(true);
  const pending = dispatch({
    kind: "project.create",
    name: "Safari",
    dir: "",
    managedWorkspace: true,
    coordinatorCli: "claude",
  });
  await dialog(false);
  await dialog(true);
  await dispatch({ kind: "project.setDraft", name: "Checkout" });
  const [request] = requests(ClefOp.PROJECT_CREATE);
  reply(
    request!.reqId,
    toBinary(
      ProjectSchema,
      create(ProjectSchema, { id: "new", name: "Safari", dir: "/private/project" })
    )
  );
  await pending;
  expect(state().projects.some((p) => p.id === "new")).toBe(true);
  expect(state()).toMatchObject({
    newProjectName: "Checkout",
    newProjectDialogOpen: true,
    activeProjectId: "project",
  });
});

it("keeps the newest project memory read across repeated settings visits", async () => {
  const { dispatch, state, paused, requests, reply } = await setup();
  paused.add(ClefOp.PROJECT_MEMORY_GET);
  const load = () => dispatch({ kind: "project.loadMemory", projectId: "project" });
  const old = load();
  const fresh = load();
  const calls = requests(ClefOp.PROJECT_MEMORY_GET);
  reply(calls[1]!.reqId, snapshot("confirmed", "two"));
  await fresh;
  reply(calls[0]!.reqId, snapshot("stale", "one"));
  await old;
  expect(state().projectMemoryByProjectId.project?.content).toBe("confirmed");
});

it("ignores a stale list and retires previews after an artifact disappears", async () => {
  const { dispatch, state, paused, requests, reply } = await setup({
    [ClefOp.PROJECT_ARTIFACT_READ]: () => artifactResult("latest", "guide.md"),
  });
  paused.add(ClefOp.PROJECT_ARTIFACTS_LIST);
  const load = () => dispatch({ kind: "project.loadArtifacts", projectId: "project" });
  const list = (index: number, paths: string[]) => {
    const call = requests(ClefOp.PROJECT_ARTIFACTS_LIST)[index]!;
    reply(
      call.reqId,
      toBinary(
        ListProjectArtifactsResponseSchema,
        create(ListProjectArtifactsResponseSchema, {
          projectId: "project",
          artifacts: paths.map((path) => ({ path, revision: "current" })),
        })
      )
    );
  };
  const old = load();
  const fresh = load();
  list(1, ["guide.md"]);
  await fresh;
  list(0, ["stale.md"]);
  await old;
  expect(state().projectArtifactsByProjectId.project?.map((row) => row.path)).toEqual(["guide.md"]);
  await dispatch({ kind: "project.readArtifact", projectId: "project", path: "guide.md" });
  expect(state().selectedArtifactContent).toBe("latest");
  const removed = load();
  list(2, []);
  await removed;
  expect(state().selectedArtifactContent).toBeNull();
  expect(state().artifactListRequest).toBeUndefined();
});
