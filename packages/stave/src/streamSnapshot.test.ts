import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
  ItemDeltaSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ReplayCompletePayloadSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncSnapshotSchema,
  SyncTopic,
  create,
  encodeProtoFrame,
  toBinary,
  turnStatus,
} from "@solir/protocol";
import { parent, sessionId, setup } from "./testSupport/continuity";

const topic = SyncTopic.SESSIONS;
const epoch = 1n;
const id = "stream";
const runId = "next";
const text = create(StreamBlockSchema, {
  id,
  sessionId,
  kind: PbStreamBlockKind.TEXT,
  role: PbStreamBlockRole.ASSISTANT,
  meta: { turnId: runId },
  streaming: true,
});

function bootstrap(seq: bigint, content: string, status: string = turnStatus.running) {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: epoch,
      topicSeqs: { [topic]: seq },
      projects: [{ id: parent.projectId, name: "Demo" }],
      sessions: [{ ...parent, latestRun: { sessionId, runId, status } }],
      initialBlocks: [{ ...text, content }],
    })
  );
}

function delta(seq: bigint, op: SyncDeltaOp, payload: Uint8Array) {
  return encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
    topic,
    epoch,
    seq,
    op,
    sessionId,
    payload,
  });
}

function append(seq: bigint, value: string) {
  const item = create(ItemDeltaSchema, { sessionId, blockId: id, delta: value });
  return delta(seq, SyncDeltaOp.ITEM_DELTA, toBinary(ItemDeltaSchema, item));
}

function replay(lastSeq: bigint) {
  const end = create(ReplayCompletePayloadSchema, { topic, epoch, lastSeq });
  return delta(lastSeq, SyncDeltaOp.REPLAY_COMPLETE, toBinary(ReplayCompletePayloadSchema, end));
}

function snapshot(seq: bigint, payload: Uint8Array, target: SyncTopic = topic) {
  return encodeProtoFrame(FRAME_KIND.SYNC_SNAPSHOT, SyncSnapshotSchema, {
    topic: target,
    epoch,
    seq,
    payload,
  });
}

describe("streaming text after desktop rejoin", () => {
  it("keeps history ahead of the prefix and consumes live and replayed text once", async () => {
    const { graph, state, emit, pages } = await setup({
      [ClefOp.SESSION_BOOTSTRAP]: () => bootstrap(5n, "First"),
    });
    expect(pages()).toHaveLength(1);
    expect(state().blockIdsBySession[sessionId]).toEqual(["answer", "current", id]);
    expect(state().blockDescriptorsBySession[sessionId]?.at(-1)).toMatchObject({
      id,
      streaming: true,
      turnId: runId,
    });
    emit(append(5n, "First"));
    emit(append(6n, " second"));
    emit(append(6n, " second"));
    expect(state().blocksById[id]?.content).toBe("First");
    emit(replay(6n));
    expect(state().blocksById[id]?.content).toBe("First second");
    expect(state().topicCursors[topic]?.seq).toBe(6);
    graph.dispose();
  });

  it("buffers a delta that precedes the bootstrap reply and drops covered events", async () => {
    const { graph, state, emit, paused, requests, dispatch, reply } = await setup();
    emit(replay(0n));
    paused.add(ClefOp.SESSION_BOOTSTRAP);
    const pending = dispatch({ kind: "session.bootstrap" });
    emit(append(1n, "before"));
    emit(append(2n, " after"));
    expect(state().topicCursors[topic]?.seq).toBe(0);
    reply(requests(ClefOp.SESSION_BOOTSTRAP).at(-1)!.reqId, bootstrap(1n, "before"));
    await pending;
    emit(replay(1n));
    expect(state().blocksById[id]?.content).toBe("before after");
    graph.dispose();
  });

  it("isolates topic cursors and joins the latest prefix to buffered text after a gap", async () => {
    const { graph, state, emit } = await setup({
      [ClefOp.SESSION_BOOTSTRAP]: () => bootstrap(5n, "A"),
    });
    emit(replay(5n));
    emit(append(8n, "D"));
    emit(snapshot(3n, bootstrap(11n, "wrong", turnStatus.done), SyncTopic.WORKSPACE));
    expect(state().topicCursors[topic]?.seq).toBe(5);
    expect(state().isStreaming).toBe(true);
    emit(snapshot(7n, bootstrap(7n, "ABC")));
    emit(snapshot(6n, bootstrap(6n, "AB")));
    expect(state().blocksById[id]?.content).toBe("ABCD");
    expect(state().blockIdsBySession[sessionId]).toEqual(["answer", "current", id]);
    expect(state().topicCursors[topic]?.seq).toBe(8);
    graph.dispose();
  });

  it("never reopens a committed item or a terminal run", async () => {
    const { graph, state, emit } = await setup({
      [ClefOp.SESSION_BOOTSTRAP]: () => bootstrap(5n, "prefix"),
    });
    emit(replay(5n));
    const done = { ...text, streaming: false, content: "final" };
    emit(delta(6n, SyncDeltaOp.ITEM_COMPLETED, toBinary(StreamBlockSchema, done)));
    emit(snapshot(7n, bootstrap(7n, "stale")));
    emit(delta(8n, SyncDeltaOp.ITEM_STARTED, toBinary(StreamBlockSchema, text)));
    emit(append(9n, "late"));
    expect(state().blocksById[id]).toMatchObject({ content: "final", streaming: false });
    emit(snapshot(10n, bootstrap(10n, "stale", turnStatus.done)));
    emit(snapshot(11n, bootstrap(11n, "late opening")));
    expect(state().isStreaming).toBe(false);
    expect(state().blockIdsBySession[sessionId]).toEqual(["answer", "current", id]);
    graph.dispose();
  });

  it("reloads durable history after a snapshot skips the final item", async () => {
    const { graph, state, dispatch, pages, emit } = await setup({
      [ClefOp.SESSION_BOOTSTRAP]: () => bootstrap(5n, "unfinished"),
    });
    emit(replay(5n));
    emit(snapshot(9n, bootstrap(9n, "stale", turnStatus.done)));
    expect(state().isStreaming).toBe(false);
    expect(state().blocksById[id]).toBeUndefined();
    expect(state().historyBySession[sessionId]).toBeUndefined();
    expect(state().blockIdsBySession[sessionId]).toEqual(["answer", "current"]);
    expect(state().blockDescriptorsBySession[sessionId]?.map((b) => b.id)).toEqual([
      "answer",
      "current",
    ]);
    await dispatch({ kind: "session.loadBlocks", sessionId });
    expect(pages()).toHaveLength(2);
    graph.dispose();
  });
});
