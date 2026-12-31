import { expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  ReadProjectArtifactResponseSchema,
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  toBinary,
} from "@solir/protocol";
import {
  currentAssignment,
  projectThreads,
  repositoryReader,
  visibleProjectThreadId,
} from "../index";
import { threadResolved } from "../types/threadAssignment";
import { parent, sessionId, setup } from "../testSupport/continuity";

const main = { ...parent, worktreeMode: "direct", worktreePath: "" };
const other = { ...main, id: "other-main", projectId: "other" };
const writer = { ...main, id: "writer", parentSessionId: sessionId, title: "Guide" };
const guide = { path: "guide.md", revision: "current", producerThreadId: writer.id };
const updatedAt = "2026-12-14T12:00:00Z";
const last = Date.parse(updatedAt);
const week = 7 * 24 * 60 * 60 * 1000;

function result(id: string, status: string) {
  return {
    ...writer,
    id,
    updatedAt,
    latestRun: { sessionId: id, runId: "current", status, acceptedSeq: 8n },
  };
}

async function project() {
  const projects = [main, other].map((root) => ({
    id: root.projectId,
    dir: "/" + root.projectId,
    mainSessionId: root.id,
  }));
  const sessions = [
    main,
    other,
    result(writer.id, "running"),
    result("reader", "done"),
    result("checking", "waiting_approval"),
    { ...other, id: "other-child", parentSessionId: other.id },
  ];
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, { daemonEpoch: 1n, projects, sessions })
        ),
      [ClefOp.PROJECT_LIST_FILES]: () =>
        toBinary(
          ListFilesResponseSchema,
          create(ListFilesResponseSchema, {
            files: [{ path: guide.path }, { path: "src", isDir: true }],
          })
        ),
      [ClefOp.PROJECT_ARTIFACTS_LIST]: () =>
        toBinary(
          ListProjectArtifactsResponseSchema,
          create(ListProjectArtifactsResponseSchema, {
            projectId: main.projectId,
            artifacts: [guide],
          })
        ),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  const viewKey = env.state().sessionViewKey;
  const pane = (id = "") => env.dispatch({ kind: "project.threads", pane: "threads", id, viewKey });
  const select = (projectId: string, threadId: string, key = viewKey) =>
    env.dispatch({ kind: "project.select", projectId, reveal: { threadId, viewKey: key } });
  return { ...env, viewKey, pane, select };
}

it("keeps both origins selectable but counts only the current child and preserves both drafts", async () => {
  const { state, emit, dispatch, graph, pane } = await project();
  const origin = (id: string, childRunId: string) =>
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        sessionId,
        op: SyncDeltaOp.SUBAGENT_UPDATED,
        payload: toBinary(
          SubagentActivitySchema,
          create(SubagentActivitySchema, {
            id,
            parentSessionId: sessionId,
            childSessionId: writer.id,
            runId: id,
            status: SubagentStatus.COMPLETED,
            toolId: "codex",
            role: "Update guide",
            proposal: { epoch: main.epoch, requestRunId: id, childRunId },
          })
        ),
      })
    );
  origin("first", "before");
  origin("second", "current");
  const rows = projectThreads(state());
  expect(rows.filter((row) => row.status === "running").map((row) => row.id)).toEqual(["second"]);
  expect(rows.find((row) => row.id === "first")?.status).toBe("continued");
  expect(currentAssignment(rows, "first")?.id).toBe("second");
  await dispatch({ kind: "composer.seedDraft", text: "For the project" });
  await pane("first");
  const binding = graph.sideChat?.(writer.id);
  if (!binding) throw new Error("Missing project thread");
  await binding.dispatcher.dispatch({ kind: "composer.seedDraft", text: "For the guide" });
  await pane("reader");
  await pane();
  await pane("second");
  expect(visibleProjectThreadId(state())).toBe(writer.id);
  expect(state().activeSessionId).toBe(sessionId);
  expect(state().composerDraft).toBe("For the project");
  expect(graph.sideChat?.(writer.id)?.getState().composerDraft).toBe("For the guide");
});

it("rejects foreign and stale sidebar clicks and ignores a late project refresh", async () => {
  const { state, paused, select, requests, reply } = await project();
  await select(other.projectId, writer.id);
  expect(state().activeSessionId).toBe(sessionId);
  paused.add(ClefOp.PROJECT_LIST_FILES);
  const first = select(other.projectId, "other-child");
  expect(state().activeSessionId).toBe(other.id);
  expect(visibleProjectThreadId(state())).toBe("other-child");
  const old = requests(ClefOp.PROJECT_LIST_FILES).at(-1);
  if (!old) throw new Error("Missing project refresh");
  paused.delete(ClefOp.PROJECT_LIST_FILES);
  await select(main.projectId, writer.id);
  expect(state().activeSessionId).toBe(other.id);
  await select(main.projectId, writer.id, state().sessionViewKey);
  reply(
    old.reqId,
    toBinary(
      ListFilesResponseSchema,
      create(ListFilesResponseSchema, { files: [{ path: "private.md" }] })
    )
  );
  await first;
  expect(visibleProjectThreadId(state())).toBe(writer.id);
  expect(state().activeSessionId).toBe(sessionId);
  expect(state().files.map((row) => row.path)).toEqual([guide.path, "src"]);
});

it("expires only idle work and starts a fresh week on explicit reopen", async () => {
  const { state } = await project();
  const rows = projectThreads(state());
  const idle = rows.find((row) => row.id === "reader");
  if (!idle) throw new Error("Missing idle row");
  const reopened = { reader: { runId: "current", reopenedAt: last + week } };
  expect(threadResolved(idle, undefined, last + week - 1)).toBe(false);
  expect(threadResolved(idle, undefined, last + week)).toBe(true);
  expect(threadResolved(idle, reopened, last + week)).toBe(false);
  expect(threadResolved(idle, reopened, last + 2 * week)).toBe(true);
  expect(threadResolved(idle, { reader: "previous" }, last + 1)).toBe(false);
  expect(rows.filter((r) => threadResolved(r, undefined, last + week))).toEqual([idle]);
});

it("binds a source read to the listed file in the visible project and refuses a late response", async () => {
  const { graph, viewKey, dispatch, paused, requests, reply, pane } = await project();
  const reader = repositoryReader(graph);
  await dispatch({ kind: "files.browse" });
  await expect(reader.previewSource(guide.path)).rejects.toThrow();
  await dispatch({ kind: "project.threads", pane: "files", viewKey });
  for (const path of ["src", "private.md", "../guide.md"])
    await expect(reader.previewSource(path)).rejects.toThrow();
  expect(requests(ClefOp.PROJECT_READ_FILE)).toHaveLength(0);
  paused.add(ClefOp.PROJECT_READ_FILE);
  const pending = reader.previewSource(guide.path);
  const call = requests(ClefOp.PROJECT_READ_FILE).at(-1);
  if (!call) throw new Error("Missing file read");
  expect(fromBinary(ReadFileRequestSchema, call.payload)).toMatchObject({
    projectId: main.projectId,
    sessionId,
    relPath: guide.path,
  });
  await pane("reader");
  reply(
    call.reqId,
    toBinary(
      ReadFileResponseSchema,
      create(ReadFileResponseSchema, { relPath: guide.path, content: "Too late" })
    )
  );
  await expect(pending).rejects.toThrow("Project changed");
});

it.each([
  { projectId: "other", artifact: guide },
  { projectId: main.projectId, artifact: { ...guide, path: "other.md" } },
  { projectId: main.projectId, artifact: { ...guide, revision: "stale" } },
  { projectId: main.projectId, artifact: { ...guide, producerThreadId: "other-child" } },
])(
  "rejects a replaced producer, project or revision from the read response %o",
  async (response) => {
    const { state, dispatch, handlers } = await project();
    handlers[ClefOp.PROJECT_ARTIFACT_READ] = () =>
      toBinary(
        ReadProjectArtifactResponseSchema,
        create(ReadProjectArtifactResponseSchema, { ...response, content: "not this version" })
      );
    await dispatch({ kind: "project.loadArtifacts", projectId: main.projectId });
    await dispatch({ kind: "project.readArtifact", projectId: main.projectId, path: guide.path });
    expect(state().selectedArtifactContent).toBeNull();
    expect(state().selectedArtifactError).toMatch(/changed/);
  }
);
