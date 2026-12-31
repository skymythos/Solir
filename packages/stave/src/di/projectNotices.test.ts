import { expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toBinary,
  TurnEventSchema,
} from "@solir/protocol";
import { parent, sessionId, setup } from "../testSupport/continuity";
import { createProjectNotices } from "./projectNotices";
import { createObjectGraph } from "./objectGraph";

function running(id: string) {
  return { sessionId: id, runId: id + "-current", status: "running", acceptedSeq: 7n };
}

async function fixture() {
  const project = { id: parent.projectId, name: "Guide", mainSessionId: sessionId, dir: "/guide" };
  const main = { ...parent, worktreePath: "", worktreeMode: "", latestRun: running(sessionId) };
  const child = {
    ...parent,
    id: "worker",
    parentSessionId: sessionId,
    latestRun: running("worker"),
  };
  const env = await setup(
    {
      [ClefOp.SESSION_BOOTSTRAP]: () =>
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            projects: [project],
            sessions: [main, child],
          })
        ),
    },
    true
  );
  onTestFinished(() => env.graph.dispose());
  const messages: string[][] = [];
  env.host.native.hostUI.notify = (title, body) => messages.push([title, body]);
  const background = () => env.dispatch({ kind: "nav.setTab", tab: "settings" });
  function finish(id: string, status = "done", error = "") {
    env.emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        op: SyncDeltaOp.TURN_COMPLETED,
        sessionId: id,
        payload: toBinary(
          TurnEventSchema,
          create(TurnEventSchema, { ...running(id), status, error })
        ),
      })
    );
  }
  return { ...env, messages, background, finish };
}

it("emits coordinator and worker notices without exposing an error or replaying a completion", async () => {
  const { messages, background, finish } = await fixture();
  await background();
  finish(sessionId);
  finish(sessionId);
  finish("worker", "failed", "Private details");
  expect(messages).toEqual([
    ["Guide", "New reply in the project conversation."],
    ["Guide", "A thread needs your attention."],
  ]);
});

it("keeps a restored preference private to the project and the primary window", async () => {
  const { graph, host, messages, background, finish } = await fixture();
  graph.projectNotices?.save("project", "off");
  const primary = createProjectNotices(host.native, () => true);
  expect(primary.settings.read("project")).toBe("off");
  expect(primary.settings.read("other")).toBe("important");
  const other = createObjectGraph({ ...host, windowId: null });
  expect(other.projectNotices).toBeUndefined();
  other.dispose();
  await background();
  finish(sessionId);
  expect(messages).toEqual([]);
});

it("does not notify for replay, another run, a detached child or a disconnected host", async () => {
  const { host, messages, state, graph, emit } = await fixture();
  const primary = createProjectNotices(host.native, () => false);
  const replay = state();
  expect(replay.replayPendingByTopic[SyncTopic.SESSIONS]).toBe(true);
  emit(
    encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
      op: SyncDeltaOp.REPLAY_COMPLETE,
      topic: SyncTopic.SESSIONS,
      epoch: 1n,
    })
  );
  const before = state();
  expect(before.replayPendingByTopic[SyncTopic.SESSIONS]).toBeUndefined();
  const child = before.sessions.find((s) => s.id === "worker")!;
  const completed = create(TurnEventSchema, { ...running("worker"), status: "failed" });
  const after = {
    ...before,
    sessions: before.sessions.map((s) => {
      if (s.id !== child.id) return s;
      return { ...s, latestRun: completed };
    }),
  };
  const event = create(SyncDeltaSchema, {
    op: SyncDeltaOp.TURN_COMPLETED,
    topic: SyncTopic.SESSIONS,
    sessionId: child.id,
  });
  const observe = primary.observe;
  observe(replay, after, event, graph.i18n);
  observe({ ...before, connected: false }, after, event, graph.i18n);
  observe(before, { ...after, projects: [] }, event, graph.i18n);
  observe(
    before,
    { ...after, sessions: [{ ...child, parentSessionId: "another" }] },
    event,
    graph.i18n
  );
  const stale = { ...child, latestRun: create(TurnEventSchema, { ...completed, runId: "old" }) };
  observe(
    before,
    { ...after, sessions: [...before.sessions.filter((s) => s.id !== child.id), stale] },
    event,
    graph.i18n
  );
  expect(messages).toEqual([]);
  observe(before, after, event, graph.i18n);
  expect(messages).toHaveLength(1);
});
