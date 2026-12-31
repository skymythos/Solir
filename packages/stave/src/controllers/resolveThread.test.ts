import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  ResolveThreadRequestSchema,
  fromBinary,
  type RpcRequest,
  encodeProtoFrame,
  FRAME_KIND,
  PbExecutionEnvironment,
  SessionSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  toBinary,
} from "@solir/protocol";
import { parseExternalAppIntent, projectThreads, threadResolved } from "../index";
import { loadPanel, durablePanel } from "../state/panelStorage";
import { parent, sessionId, setup } from "../testSupport/continuity";

const main = { ...parent, worktreeMode: "direct", worktreePath: "" };
const child = { ...main, id: "child", parentSessionId: sessionId };
const project = { id: main.projectId, dir: "/repo", mainSessionId: sessionId };

function answer(id: string, status: string) {
  return { ...child, id, latestRun: { sessionId: id, runId: "one", status, acceptedSeq: 5n } };
}

function confirmation(req: RpcRequest) {
  const {
    sessionId: id,
    runId,
    resolved,
    expectedVersion,
  } = fromBinary(ResolveThreadRequestSchema, req.payload);
  return toBinary(
    SessionSchema,
    create(SessionSchema, {
      ...child,
      id,
      threadResolution: {
        runId,
        resolved,
        version: expectedVersion + 1,
        changedAtMs: BigInt(Date.now()),
      },
    })
  );
}

async function openProject() {
  const sessions = [
    main,
    child,
    answer("done", "done"),
    answer("failed", "failed"),
    answer("running", "running"),
    { ...answer("approval", "done"), pendingApproval: true },
    { ...child, id: "other", parentSessionId: "different" },
    { ...child, id: "remote", executionEnv: PbExecutionEnvironment.REMOTE },
    { ...child, id: "archived", archived: true },
  ];
  const env = await setup({
    [ClefOp.PROJECT_RESOLVE_THREAD]: confirmation,
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, { daemonEpoch: 1n, projects: [project], sessions })
      ),
  });
  onTestFinished(() => env.graph.dispose());
  const viewKey = env.state().sessionViewKey;
  const command = {
    kind: "project.resolveThread",
    viewKey,
    id: child.id,
    runId: "",
    resolved: true,
    expectedVersion: 0,
  } as const;
  const panel = () => loadPanel({ windowId: "main", storage: env.host.native.storage }, viewKey);
  const mark = (id: string) =>
    env.state().sessions.find((item) => item.id === id)?.threadResolution;
  return { ...env, command, panel, mark };
}

describe("Local project thread resolution", () => {
  it("saves each confirmed decision on the child and supersedes the local legacy mark", async () => {
    const { command, dispatch, panel, state, mark, requests } = await openProject();
    const done = { ...command, id: "done", runId: "one" };
    await dispatch(command);
    await dispatch(done);
    expect(mark("child")).toMatchObject({ runId: "", resolved: true, version: 1 });
    expect(mark("done")).toMatchObject({ runId: "one", resolved: true, version: 1 });
    expect(panel().resolvedThreads).toBeUndefined();
    await dispatch({ kind: "session.select", sessionId: child.id });
    await dispatch({ kind: "session.select", sessionId });
    await dispatch({ ...done, resolved: false });
    expect(requests(ClefOp.PROJECT_RESOLVE_THREAD)).toHaveLength(2);
    await dispatch({ ...done, resolved: false, expectedVersion: 1 });
    expect(mark("done")).toMatchObject({ runId: "one", resolved: false, version: 2 });
    const current = projectThreads(state()).find((row) => row.child?.id === done.id);
    expect(threadResolved(current!, { done: "one" }, Date.now())).toBe(false);
    await dispatch({ ...command, resolved: false, expectedVersion: 1 });
    expect(mark("child")).toMatchObject({ runId: "", resolved: false, version: 2 });
  });

  it("preserves a newer reopen when the original confirmation and an older sync arrive late", async () => {
    const { command, dispatch, paused, requests, reply, emit, mark } = await openProject();
    paused.add(ClefOp.PROJECT_RESOLVE_THREAD);
    const pending = dispatch(command);
    const [request] = requests(ClefOp.PROJECT_RESOLVE_THREAD);
    expect(mark(child.id)).toBeUndefined();
    const publish = (version: number) =>
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          op: SyncDeltaOp.SESSION_UPDATED,
          sessionId: child.id,
          payload: toBinary(
            SessionSchema,
            create(SessionSchema, {
              ...child,
              threadResolution: {
                version,
                runId: "",
                resolved: version === 1,
                changedAtMs: BigInt(version),
              },
            })
          ),
        })
      );
    publish(2);
    expect(mark(child.id)?.version).toBe(2);
    reply(request!.reqId, confirmation(request!));
    await pending;
    publish(1);
    expect(mark(child.id)).toMatchObject({ version: 2, resolved: false });
  });

  it("rejects stale, external, nonlocal, running, failed and approval-bound actions", async () => {
    const { command, dispatch, requests } = await openProject();
    expect(() => parseExternalAppIntent(command)).toThrow();
    await dispatch({ ...command, viewKey: "old" });
    await dispatch({ ...command, id: "done", runId: "old" });
    for (const id of ["other", "remote", "archived", sessionId]) await dispatch({ ...command, id });
    for (const id of ["approval", "failed", "running"])
      await dispatch({ ...command, id, runId: "one" });
    expect(requests(ClefOp.PROJECT_RESOLVE_THREAD)).toEqual([]);
  });

  it("never applies a resolution from an earlier run to a later reply", async () => {
    const { command, dispatch, emit, state, mark } = await openProject();
    const done = { ...command, id: "done", runId: "one" };
    await dispatch(done);
    expect(mark("done")?.runId).toBe("one");
    const reply = answer(done.id, "done");
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        op: SyncDeltaOp.SESSION_UPDATED,
        sessionId: done.id,
        payload: toBinary(
          SessionSchema,
          create(SessionSchema, {
            ...reply,
            latestRun: { ...reply.latestRun, runId: "two", acceptedSeq: 6n },
          })
        ),
      })
    );
    const current = projectThreads(state()).find((row) => row.child?.id === done.id);
    expect(current?.child?.latestRun?.runId).toBe("two");
    expect(mark("done")?.runId).not.toBe("two");
    await dispatch({ ...done, runId: "two", expectedVersion: 1 });
    await dispatch({ ...done, resolved: false });
    expect(mark("done")?.runId).toBe("two");
  });

  it("discards malformed stored markers while retaining idle threads", () => {
    expect(durablePanel({ resolvedThreads: ["one"] }).resolvedThreads).toBeUndefined();
    expect(
      durablePanel({ resolvedThreads: { "": "bad", bad: true, nil: null, idle: "", done: "one" } })
        .resolvedThreads
    ).toEqual({ idle: "", done: "one" });
  });
});
