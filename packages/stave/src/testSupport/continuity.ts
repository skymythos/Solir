import { createObjectGraph } from "../index";
import { sessionHost } from "./sessionHost";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  SessionQueueListResponseSchema,
  ForkSessionRequestSchema,
  SendPromptResponseSchema,
  SendPromptRequestSchema,
  SessionSchema,
  StreamBlockSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  RpcRequestSchema,
  RpcResponseSchema,
  SyncDeltaSchema,
  SyncDeltaOp,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
  type MessageShape,
} from "@solir/protocol";
export const sessionId = "original";
export const parent = {
  id: sessionId,
  title: "Notes",
  toolId: "codex",
  epoch: 7n,
  lastSeq: 4n,
  revision: "head",
  eventCount: 4,
  projectId: "project",
  worktreeMode: "worktree",
  worktreePath: "/tmp/copy",
};
const question = create(StreamBlockSchema, {
  id: "question",
  role: PbStreamBlockRole.USER,
  kind: PbStreamBlockKind.TEXT,
  sessionId,
  content: "original question",
  meta: { turnId: "first", eventSeq: 1n, attachments: ["inputs/image.png"] },
});
const answer = create(StreamBlockSchema, {
  id: "answer",
  role: PbStreamBlockRole.ASSISTANT,
  kind: PbStreamBlockKind.TEXT,
  sessionId,
  content: "original response",
  meta: { turnId: "first", eventSeq: 2n },
});
const latest = create(StreamBlockSchema, {
  sessionId,
  role: PbStreamBlockRole.USER,
  kind: PbStreamBlockKind.TEXT,
  id: "current",
  content: "next question",
  meta: { eventSeq: 4n, turnId: "next" },
});
export function packPage(before = false) {
  let blocks = [answer, latest];
  let nextBeforeSeq = 2n;
  if (before) {
    blocks = [question];
    nextBeforeSeq = 0n;
  }
  return toBinary(
    LoadSessionBlocksResponseSchema,
    create(LoadSessionBlocksResponseSchema, {
      sessionId,
      blocks,
      epoch: 7n,
      revision: "head",
      latestSeq: 4n,
      hasMore: !before,
      nextBeforeSeq,
    })
  );
}
type PageRequest = MessageShape<typeof LoadSessionBlocksRequestSchema>;
type ForkRequest = MessageShape<typeof ForkSessionRequestSchema>;
export function branch(input: ForkRequest, id: string) {
  return toBinary(
    SessionSchema,
    create(SessionSchema, {
      id,
      parentSessionId: input.sessionId,
      parentSeq: input.upToSeq,
      parentEpoch: input.expectedEpoch,
      projectId: "project",
      toolId: "codex",
      sideChat: input.worktreeMode === "side_chat",
      worktreeMode: "linked",
      title: "New Chat",
      revision: "branch",
      epoch: 9n,
    })
  );
}
function endpoints() {
  let children = 0;
  const handlers: Partial<Record<ClefOp, (r: RpcRequest) => Uint8Array>> = {
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          sessions: [parent],
          projects: [{ id: "project", dir: "/tmp/host", name: "Demo", isGitRepo: true }],
        })
      ),
    [ClefOp.SESSION_LOAD_BLOCKS]: (req) => {
      const input = fromBinary(LoadSessionBlocksRequestSchema, req.payload);
      if (input.sessionId !== sessionId) return new Uint8Array();
      return packPage(input.beforeSeq > 0n);
    },
    [ClefOp.SESSION_FORK]: (r) =>
      branch(fromBinary(ForkSessionRequestSchema, r.payload), "child-" + ++children),
    [ClefOp.SESSION_REVISE]: () =>
      toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, { userEventSeq: 1n, runId: "replacement" })
      ),
    [ClefOp.SESSION_SEND]: () =>
      toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, { runId: "run", userEventSeq: 2n })
      ),
    [ClefOp.SESSION_QUEUE_UPSERT]: () =>
      toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, {
          sessionId,
          items: [{ sessionId, id: "queued", prompt: "queued prompt", followUp: { runId: "run" } }],
        })
      ),
  };
  return handlers;
}
export async function setup(overrides: ReturnType<typeof endpoints> = {}, desktop = false) {
  const handlers = { ...endpoints(), ...overrides };
  const sent: RpcRequest[] = [];
  const listeners = new Set<(bytes: ArrayBuffer) => void>();
  const emit = (bytes: Uint8Array) => {
    for (const cb of listeners) cb(toArrayBuffer(bytes));
  };
  const reply = (reqId: string, payload: Uint8Array) =>
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { ok: true, reqId, payload }));
  const paused = new Set<ClefOp>();
  const host = sessionHost({
    async send(data) {
      for (const f of decodeBinaryFramesChunked(new Uint8Array(data)).frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sent.push(req);
        if (!paused.has(req.op)) reply(req.reqId, handlers[req.op]?.(req) ?? new Uint8Array());
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  });
  if (desktop) host.capabilities = { ...host.capabilities, supportsLocalPty: true };
  const graph = createObjectGraph(host);
  const dispatch = graph.dispatcher.dispatch;
  const requests = (op: ClefOp) => sent.filter((r) => r.op === op);
  const pages = (): PageRequest[] =>
    requests(ClefOp.SESSION_LOAD_BLOCKS).map((r) =>
      fromBinary(LoadSessionBlocksRequestSchema, r.payload)
    );
  const revisions = () =>
    requests(ClefOp.SESSION_REVISE).map((r) => fromBinary(SendPromptRequestSchema, r.payload));
  const forks = () =>
    requests(ClefOp.SESSION_FORK).map((r) => fromBinary(ForkSessionRequestSchema, r.payload));
  await dispatch({ kind: "session.bootstrap" });
  await dispatch({ kind: "session.select", sessionId });
  const update = (revision: string, epoch = 7n) =>
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.UNSPECIFIED,
        op: SyncDeltaOp.SESSION_UPDATED,
        sessionId,
        payload: toBinary(SessionSchema, create(SessionSchema, { ...parent, epoch, revision })),
      })
    );
  return {
    host,
    emit,
    graph,
    dispatch,
    state: graph.getState,
    handlers,
    requests,
    reply,
    paused,
    pages,
    revisions,
    forks,
    update,
  };
}
