import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  SessionSchema,
  SessionProcessesRequestSchema,
  SessionProcessesResponseSchema,
  SessionSearchRequestSchema,
  SessionSearchResponseSchema,
  SyncDeltaSchema,
  SyncDeltaOp,
  SyncTopic,
  toBinary,
} from "@solir/protocol";
import { parseExternalAppIntent } from "./index";
import { parent, sessionId, setup } from "./testSupport/continuity";

function matches(blockId: string, epoch = 7n, nextBeforeSeq = 0n) {
  return toBinary(
    SessionSearchResponseSchema,
    create(SessionSearchResponseSchema, {
      epoch,
      nextBeforeSeq,
      hits: [{ blockId, sessionId, eventSeq: nextBeforeSeq + 1n, epoch, length: 5 }],
    })
  );
}
const find = "conversation.find";
describe("Search ownership", () => {
  it("ignores superseded and dismissed searches including pending replies", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, reply, paused, requests } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.SESSION_SEARCH;
    paused.add(op);
    await dispatch({ kind: find, action: "query", query: "alpha" });
    const older = dispatch({ kind: find, action: "search" });
    await dispatch({ kind: find, action: "query", query: "bravo" });
    const newer = dispatch({ kind: find, action: "search" });
    reply(requests(op)[1]?.reqId ?? "", matches("current"));
    await newer;
    reply(requests(op)[0]?.reqId ?? "", matches("old"));
    await older;
    expect(state().findBySession[sessionId]).toMatchObject({
      query: "bravo",
      status: "ready",
      hits: [{ blockId: "current" }],
    });
    await dispatch({ kind: find, action: "query", regex: true });
    const closing = dispatch({ kind: find, action: "search" });
    await dispatch({ kind: find, action: "close" });
    reply(requests(op)[2]?.reqId ?? "", matches("current"));
    await closing;
    expect(state().findBySession[sessionId]).toBeUndefined();
  });
  it("paginates against a fixed epoch and wraps from the anchor in both directions", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, handlers, requests } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.SESSION_SEARCH;
    handlers[op] = (req) => {
      const input = fromBinary(SessionSearchRequestSchema, req.payload);
      if (input.beforeSeq) return matches("answer");
      return matches("current", 7n, 3n);
    };
    await dispatch({
      kind: find,
      action: "jump",
      blockId: "answer",
      query: "result",
      caseSensitive: true,
    });
    await dispatch({ kind: find, action: "search" });
    const current = () => state().findBySession[sessionId];
    expect(current()).toMatchObject({
      status: "ready",
      index: 0,
      hits: [{ blockId: "answer" }, { blockId: "current" }],
    });
    expect(
      requests(op).map((r) => fromBinary(SessionSearchRequestSchema, r.payload))
    ).toMatchObject([
      { beforeSeq: 0n, expectedEpoch: 7n, caseSensitive: true },
      { beforeSeq: 3n, expectedEpoch: 7n },
    ]);
    await dispatch({ kind: find, action: "move", step: -1 });
    expect(current()?.index).toBe(1);
    await dispatch({ kind: find, action: "move", step: 1 });
    expect(current()?.index).toBe(0);
    handlers[op] = () => matches("other", 8n);
    await dispatch({ kind: find, action: "query", query: "changed" });
    await dispatch({ kind: find, action: "search" });
    expect(current()).toMatchObject({ status: "stale", hits: [] });
  });
});

describe("Conversation control", () => {
  it("preserves newer goal revisions through late session updates and explicit removal", async ({
    onTestFinished,
  }) => {
    const { graph, state, emit, update } = await setup();
    onTestFinished(() => graph.dispose());
    const send = (goalVersion: bigint, objective?: string) => {
      const goal = objective && { objective, status: "active", budgetTokens: 100n };
      const session = create(SessionSchema, { ...parent, goalVersion, goal: goal || undefined });
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.UNSPECIFIED,
          op: SyncDeltaOp.SESSION_UPDATED,
          sessionId,
          payload: toBinary(SessionSchema, session),
        })
      );
    };
    send(2n, "Current");
    send(1n, "Old");
    update("next");
    expect(state().sessions[0]).toMatchObject({
      revision: "next",
      goalVersion: 2,
      goal: { objective: "Current" },
    });
    send(3n);
    send(2n, "Current");
    expect(state().sessions[0]?.goal).toBeUndefined();
    expect(state().sessions[0]?.goalVersion).toBe(3);
  });
  it("never stops a process from a stale list", async ({ onTestFinished }) => {
    const { graph, state, handlers, dispatch, requests } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.SESSION_PROCESSES;
    handlers[op] = () =>
      toBinary(
        SessionProcessesResponseSchema,
        create(SessionProcessesResponseSchema, {
          sessionId,
          available: true,
          revision: "live",
          processes: [{ processId: "server", command: "dev" }],
        })
      );
    const command = { kind: "session.processes", sessionId } as const;
    await dispatch({ ...command, action: "list" });
    expect(state().processesBySession[sessionId]?.snapshot?.revision).toBe("live");
    await dispatch({ ...command, action: "stop", revision: "expired", processId: "server" });
    await dispatch({ ...command, action: "stop-all", revision: "expired" });
    await dispatch({ ...command, action: "stop", revision: "live", processId: "server" });
    expect(
      requests(op).map((r) => fromBinary(SessionProcessesRequestSchema, r.payload))
    ).toMatchObject([
      { action: "list" },
      { action: "stop", revision: "live", sessionId, processId: "server" },
    ]);
  });
  it("keeps tools and remote writes off the external dispatch surface", () => {
    for (const intent of [
      "githubPr.review",
      "composer.references",
      "session.goal",
      "session.processes",
      "session.queueRecover",
      find,
      "conversation.resources",
      "ui.toggleSummary",
    ]) {
      expect(() => parseExternalAppIntent({ kind: intent, action: "load", sessionId })).toThrow();
    }
  });
});
