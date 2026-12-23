import { describe, expect, it } from "vitest";
import {
  createObjectGraph,
  parseExternalAppIntent,
  type StaveObjectGraph,
  type WorkspaceTabDescriptor,
} from "./index";
import { sessionHost } from "./testSupport/sessionHost";
import { durablePanel } from "./state/panelStorage";
import { parseReviewTarget, detachedReviewTarget } from "./state/turnReview";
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
  SessionReceiptRequestSchema,
  SessionRevertedPayloadSchema,
  ForkSessionRequestSchema,
  GitStatusResponseSchema,
  GitStatusRequestSchema,
  UploadAttachmentResponseSchema,
  UploadAttachmentRequestSchema,
  SendPromptResponseSchema,
  SendPromptRequestSchema,
  SessionSchema,
  StreamBlockSchema,
  TurnEventSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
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
const sessionId = "original";
const parent = {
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
function packPage(before = false) {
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
function branch(input: ForkRequest, id: string) {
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
async function setup() {
  const handlers = endpoints();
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
function editId(graph: StaveObjectGraph) {
  const action = graph.getState().historyActions[sessionId];
  if (!action) throw new Error("No interaction");
  return action.id;
}
describe("Conversation history", () => {
  it("hydrates one earlier page at a time without inserting rows twice", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, pages, paused, reply, requests, state } = await setup();
    onTestFinished(() => graph.dispose());
    expect(pages()).toMatchObject([{ beforeSeq: 0n, limit: 100 }]);
    expect(state().blockIdsBySession[sessionId]).toEqual(["answer", "current"]);
    paused.add(ClefOp.SESSION_LOAD_BLOCKS);
    const older = () => dispatch({ kind: "session.loadBlocks", sessionId, older: true });
    const a = older();
    const b = older();
    expect(pages()[1]).toMatchObject({ beforeSeq: 2n, expectedEpoch: 7n });
    reply(requests(ClefOp.SESSION_LOAD_BLOCKS)[1]?.reqId ?? "", packPage(true));
    await Promise.all([a, b]);
    await older();
    expect(pages()).toHaveLength(2);
    expect(state().blockIdsBySession[sessionId]).toEqual(["question", "answer", "current"]);
    expect(state().historyBySession[sessionId]).toMatchObject({ epoch: 7, cursor: 0 });
  });
  it("discards a late result after an epoch change", async ({ onTestFinished }) => {
    const { graph, dispatch, paused, reply, requests, state, update } = await setup();
    onTestFinished(() => graph.dispose());
    paused.add(ClefOp.SESSION_LOAD_BLOCKS);
    const a = dispatch({ kind: "session.loadBlocks", sessionId, older: true });
    const req = requests(ClefOp.SESSION_LOAD_BLOCKS).at(-1);
    update("new-head", 8n);
    reply(req?.reqId ?? "", packPage(true));
    await a;
    expect(state().blocksById.question).toBeUndefined();
    expect(state().sessions.find((x) => x.id === sessionId)?.revision).toBe("new-head");
    expect(state().loadingSessionIds[sessionId]).toBeUndefined();
  });
  it("resolves a split turn across pages, cancels, then retries the correct message and attachments", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, revisions, pages } = await setup();
    onTestFinished(() => graph.dispose());
    const retry = () => dispatch({ kind: "history.action", action: "retry", blockId: "answer" });
    await retry();
    expect(pages().at(-1)?.beforeSeq).toBe(2n);
    expect(state().historyActions[sessionId]).toMatchObject({
      mode: "retry",
      blockId: "question",
      text: "original question",
      revision: "head",
    });
    await dispatch({ kind: "history.action", action: "cancel", id: editId(graph) });
    expect(revisions()).toHaveLength(0);
    await retry();
    const id = editId(graph);
    await Promise.all([1, 2].map(() => dispatch({ kind: "history.action", action: "send", id })));
    expect(revisions()).toMatchObject([
      {
        replaceEventSeq: 1n,
        replaceBlockId: "question",
        expectedRevision: "head",
        prompt: "original question",
        attachments: ["inputs/image.png"],
      },
    ]);
    expect(state().historyActions[sessionId]).toBeUndefined();
  });
  it("rechecks an unconfirmed edit by receipt without repeating the prompt", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, requests, handlers, revisions } = await setup();
    onTestFinished(() => graph.dispose());
    handlers[ClefOp.SESSION_REVISE] = () => {
      throw new Error("Disconnected after acceptance");
    };
    handlers[ClefOp.SESSION_RECEIPT] = () => {
      throw new Error("Still offline");
    };
    await dispatch({ kind: "history.action", action: "edit", blockId: "current" });
    const id = editId(graph);
    await dispatch({ kind: "history.action", action: "change", id, text: "revised" });
    const submit = { kind: "history.action" as const, action: "send" as const, id };
    await dispatch(submit);
    expect(state().historyActions[sessionId]).toMatchObject({
      text: "revised",
      pending: false,
      error: "uncertain",
    });
    expect(state().pendingReceipts[sessionId]).toBe(id);
    await dispatch(submit);
    handlers[ClefOp.SESSION_RECEIPT] = () =>
      toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, {
          userEventSeq: 3n,
          runId: "revised",
          run: { sessionId, runId: "revised", acceptedSeq: 3n, status: "done" },
        })
      );
    await dispatch({ kind: "history.action", action: "reload", id });
    expect(revisions()).toHaveLength(1);
    expect(
      requests(ClefOp.SESSION_RECEIPT).map(
        (r) => fromBinary(SessionReceiptRequestSchema, r.payload).requestKey
      )
    ).toEqual([id, id]);
    expect(state().pendingReceipts[sessionId]).toBeUndefined();
    expect(state().historyActions[sessionId]).toBeUndefined();
    expect(state().isStreaming).toBe(false);
  });
  it("requires a second review after new messages arrive and preserves the unsent text", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, update, revisions, state } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "composer.seedDraft", text: "unfinished draft" });
    await dispatch({ kind: "history.action", action: "edit", blockId: "current" });
    const id = editId(graph);
    await dispatch({ kind: "history.action", action: "change", id, text: "corrected question" });
    update("newer");
    await dispatch({ kind: "history.action", action: "send", id });
    expect(revisions()).toHaveLength(0);
    expect(state().historyActions[sessionId]).toMatchObject({
      text: "corrected question",
      error: "changed",
    });
    await dispatch({ kind: "history.action", action: "acceptNewer", id });
    expect(state().historyActions[sessionId]).toMatchObject({
      reviewedNewer: true,
      revision: "newer",
    });
    await dispatch({ kind: "history.action", action: "send", id });
    expect(revisions()).toMatchObject([
      { expectedRevision: "newer", replaceBlockId: "current", prompt: "corrected question" },
    ]);
    expect(state().composerDraft).toBe("unfinished draft");
  });
  it("blocks a rewrite while a follow-up is queued but keeps the copy action", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, revisions, state } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "history.action", action: "edit", blockId: "current" });
    const id = editId(graph);
    await dispatch({ kind: "composer.seedDraft", text: "keep" });
    await dispatch({
      kind: "session.queueUpsert",
      sessionId,
      mutation: "enqueue",
      prompt: "queued prompt",
    });
    await dispatch({ kind: "history.action", action: "send", id });
    expect(revisions()).toHaveLength(0);
    await dispatch({ kind: "history.action", action: "followUp", id });
    expect(state().composerDraft).toBe("keep\n\nnext question");
  });
  it.each([
    ["same_worktree", "linked"],
    ["new_worktree", "new_worktree"],
  ] as const)("branches a specific turn via %s only once", async (mode, submitted) => {
    const { graph, dispatch, state, forks } = await setup();
    try {
      await dispatch({ kind: "history.action", action: "fork", blockId: "answer" });
      expect(forks()).toHaveLength(0);
      const branchHere = () =>
        dispatch({ kind: "session.forkAtTurn", sessionId, upToSeq: 2, worktreeMode: mode });
      await Promise.all([branchHere(), branchHere()]);
      expect(forks()).toMatchObject([
        {
          sessionId,
          worktreeMode: submitted,
          anchorBlockId: "answer",
          upToSeq: 2n,
          expectedEpoch: 7n,
        },
      ]);
      expect(state().activeSessionId).toBe("child-1");
    } finally {
      graph.dispose();
    }
  });
});

function side(graph: StaveObjectGraph, id: string) {
  const view = graph.sideChat?.(id);
  if (!view) throw new Error("Expected the active parent's side chat");
  return view;
}
describe("Side chats", () => {
  it("marks a side response completed after focus moved, once, until the child is read", async ({
    onTestFinished,
  }) => {
    const { emit, graph, dispatch, state } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "sidechat.open" });
    const sid = "child-1";
    const turn = (op: SyncDeltaOp, status: string) =>
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.UNSPECIFIED,
          sessionId: sid,
          op,
          payload: toBinary(
            TurnEventSchema,
            create(TurnEventSchema, { sessionId: sid, status, runId: "delayed", acceptedSeq: 1n })
          ),
        })
      );
    turn(SyncDeltaOp.TURN_STARTED, "running");
    expect(state().unreadBySession[sid]).toBeUndefined();
    await dispatch({ kind: "sidechat.open" });
    turn(SyncDeltaOp.TURN_COMPLETED, "done");
    expect(state().unreadBySession[sid]).toBe(1);
    await dispatch({ kind: "sidechat.open", targetId: sid });
    expect(state().unreadBySession[sid]).toBeUndefined();
    await dispatch({ kind: "sidechat.open", targetId: "child-2" });
    turn(SyncDeltaOp.TURN_COMPLETED, "done");
    expect(state().unreadBySession[sid]).toBeUndefined();
  });
  it("reviews a linked copy before allowing a side chat to work independently", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, requests, handlers } = await setup();
    onTestFinished(() => graph.dispose());
    handlers[ClefOp.GIT_STATUS] = () =>
      toBinary(
        GitStatusResponseSchema,
        create(GitStatusResponseSchema, {
          isGitRepo: true,
          branch: "parent-work",
          headSha: "abcdef",
          baselineRevision: "work-1",
        })
      );
    await dispatch({ kind: "sidechat.open" });
    const child = side(graph, "child-1");
    const send = child.dispatcher.dispatch;
    await send({ kind: "composer.setMode", mode: "write" });
    await send({ kind: "composer.seedDraft", text: "Write notes" });
    await send({
      kind: "chat.send",
      sessionId: "child-1",
      cli: "codex",
      idempotencyKey: "prepare-notes",
      prompt: "Write notes",
    });
    const inspection = requests(ClefOp.GIT_STATUS)
      .map((req) => fromBinary(GitStatusRequestSchema, req.payload))
      .find((req) => req.inspectBaseline);
    expect(inspection).toMatchObject({ projectId: "project", sessionId: "child-1" });
    const review = child.getState().composerReview;
    expect(review?.baseline?.branch).toBe("parent-work");
    expect(review?.sourceDirectory).toBe(parent.worktreePath);
    expect(review?.linkedSource).toBe(true);
    expect(state().composerReview).toBeNull();
    expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
    await send({
      kind: "composer.confirmSend",
      id: review?.id ?? "",
      handoff: "",
      baseline: "current",
      untracked: [],
    });
    expect(
      requests(ClefOp.SESSION_SEND).map((req) => fromBinary(SendPromptRequestSchema, req.payload))
    ).toMatchObject([
      {
        sessionId: "child-1",
        workspaceMode: "write",
        baselineRevision: "work-1",
        baselineMode: "current",
      },
    ]);
    expect(state().activeSessionId).toBe(sessionId);
  });
  it("keeps each composer, quote and draft attached to its owner after close and reentry", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, forks, requests } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "composer.seedDraft", text: "Main draft" });
    await dispatch({ kind: "sidechat.open", blockId: "answer", quote: "original response" });
    const first = state().activeWorkspaceTabId;
    const child = side(graph, "child-1");
    expect(child.getState().activeSessionId).toBe("child-1");
    expect(child.getState().composerQuote?.text).toBe("original response");
    expect(forks()).toMatchObject([
      {
        sessionId,
        worktreeMode: "side_chat",
        upToSeq: 2n,
        anchorBlockId: "answer",
        expectedEpoch: 7n,
      },
    ]);
    await child.dispatcher.dispatch({ kind: "composer.seedDraft", text: "First draft" });
    await dispatch({ kind: "sidechat.open" });
    const other = side(graph, "child-2");
    await other.dispatcher.dispatch({ kind: "composer.seedDraft", text: "Other draft" });
    expect(other.getState().composerQuote).toBeNull();
    expect(child.getState().composerDraft).toBe("First draft");
    expect(state().composerDraft).toBe("Main draft");
    expect(state().workspaceTabs.filter((x) => x.kind === "sidechat")).toHaveLength(2);
    await dispatch({ kind: "workspaceTab.close", tabId: first });
    expect(state().sideClose).toBeUndefined();
    await dispatch({ kind: "sidechat.open", targetId: "child-1" });
    const reopened = side(graph, "child-1");
    expect(reopened.getState().composerDraft).toBe("First draft");
    await reopened.dispatcher.dispatch({
      kind: "chat.send",
      cli: "codex",
      sessionId: "child-1",
      prompt: "First draft",
      idempotencyKey: "side-send",
    });
    const sends = requests(ClefOp.SESSION_SEND).map((r) =>
      fromBinary(SendPromptRequestSchema, r.payload)
    );
    expect(sends).toMatchObject([
      { sessionId: "child-1", prompt: "> original response\n\nFirst draft", workspaceMode: "read" },
    ]);
    expect(child.getState().composerDraft).toBe("");
    expect(other.getState().composerDraft).toBe("Other draft");
    expect(state().isStreaming).toBe(false);
    expect(state().activeSessionId).toBe(sessionId);
    expect(state().composerDraft).toBe("Main draft");
  });
  it("reopens search hits beside their own parent without promoting a side chat to the main pane", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, forks } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "sidechat.open" });
    await dispatch({ kind: "sidechat.open" });
    await dispatch({ kind: "session.select", sessionId: "child-1" });
    expect(state().activeSessionId).toBe(sessionId);
    expect(state().workspaceTabs.find((x) => x.id === state().activeWorkspaceTabId)?.targetId).toBe(
      "child-1"
    );
    expect(forks()).toHaveLength(2);
  });
  it("binds the deferred child to its opener without stealing the next selection", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, paused, reply, requests, forks } = await setup();
    onTestFinished(() => graph.dispose());
    paused.add(ClefOp.SESSION_FORK);
    const creating = dispatch({ kind: "sidechat.open" });
    const tabId = state().activeWorkspaceTabId;
    await dispatch({ kind: "workspaceTab.close", tabId });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    const op = requests(ClefOp.SESSION_FORK).at(-1);
    const req = forks().at(-1);
    if (!op || !req) throw new Error("Missing side request");
    reply(op.reqId, branch(req, "deferred"));
    await creating;
    expect(state().workbenchTab).toBe("diff");
    expect(state().closedTabUndoStack.find((x) => x.id === tabId)?.targetId).toBe("deferred");
    await dispatch({ kind: "workspaceTab.undoClose" });
    expect(state().workspaceTabs.find((x) => x.id === tabId)?.targetId).toBe("deferred");
    expect(forks()).toHaveLength(1);
  });
  it("opens a slash command in an independent session and refuses nesting", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, requests, forks } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "composer.seedDraft", text: "/side question" });
    await dispatch({ kind: "sidechat.open", prompt: "question" });
    const child = side(graph, "child-1");
    expect(state().composerDraft).toBe("");
    expect(state().composerQuote).toBeNull();
    await child.dispatcher.dispatch({ kind: "sidechat.open" });
    expect(forks()).toHaveLength(1);
    expect(
      requests(ClefOp.SESSION_SEND).map((r) => fromBinary(SendPromptRequestSchema, r.payload))
    ).toMatchObject([{ sessionId: "child-1", prompt: "question" }]);
  });
  it("moves a slash command quote and local attachment to the child exactly once", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, handlers, paused, requests, forks, reply } = await setup();
    onTestFinished(() => graph.dispose());
    handlers[ClefOp.SESSION_UPLOAD_ATTACHMENT] = () =>
      toBinary(
        UploadAttachmentResponseSchema,
        create(UploadAttachmentResponseSchema, { path: "solir://attachments/child/draft" })
      );
    await dispatch({
      kind: "composer.setQuote",
      role: "assistant",
      blockId: "answer",
      text: "earlier answer",
    });
    await dispatch({
      kind: "composer.uploadAttachment",
      filename: "notes.md",
      contentBase64: "YQ==",
      mediaType: "text/plain",
      viewKey: state().sessionViewKey,
    });
    await dispatch({ kind: "composer.seedDraft", text: "/side  inspect notes" });
    paused.add(ClefOp.SESSION_FORK);
    const command = { kind: "sidechat.open" as const, prompt: "inspect notes" };
    const opening = dispatch(command);
    await dispatch(command);
    expect(forks()).toHaveLength(1);
    const req = forks().at(-1);
    const op = requests(ClefOp.SESSION_FORK).at(-1);
    if (!req || !op) throw new Error("No opening side chat");
    reply(op.reqId, branch(req, "child"));
    await opening;
    expect(
      requests(ClefOp.SESSION_UPLOAD_ATTACHMENT).map((r) =>
        fromBinary(UploadAttachmentRequestSchema, r.payload)
      )
    ).toMatchObject([{ sessionId: "child", filename: "notes.md" }]);
    expect(
      requests(ClefOp.SESSION_SEND).map((r) => fromBinary(SendPromptRequestSchema, r.payload))
    ).toMatchObject([
      {
        sessionId: "child",
        prompt: "> earlier answer\n\ninspect notes",
        attachments: ["solir://attachments/child/draft"],
      },
    ]);
    expect(state().composerAttachments).toHaveLength(0);
    expect(state().composerQuote).toBeNull();
    expect(state().composerDraft).toBe("");
    expect(state().composerSending).toBe(false);
  });
  it("retains the new parent draft while the slash command opens", async ({ onTestFinished }) => {
    const { graph, state, dispatch, paused, requests, forks, reply } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "composer.seedDraft", text: "/side question" });
    paused.add(ClefOp.SESSION_FORK);
    const opening = dispatch({ kind: "sidechat.open", prompt: "question" });
    await dispatch({
      kind: "composer.edit",
      viewKey: state().sessionViewKey,
      text: "another thought",
    });
    const req = forks().at(-1);
    const op = requests(ClefOp.SESSION_FORK).at(-1);
    if (!req || !op) throw new Error("No opening side chat");
    reply(op.reqId, branch(req, "child"));
    await opening;
    expect(state().composerDraft).toBe("another thought");
    expect(state().composerSending).toBe(false);
  });
  it("does not discard a newer temporary draft when an old close confirmation arrives", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state } = await setup();
    onTestFinished(() => graph.dispose());
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "sidechat" });
    const tabId = state().activeWorkspaceTabId;
    const edit = (text: string) =>
      dispatch({ kind: "composer.edit", sideChat: true, text, viewKey: state().sessionViewKey });
    await edit("first");
    await dispatch({ kind: "workspaceTab.close", tabId });
    const pending = state().sideClose;
    if (!pending) throw new Error("Expected confirmation");
    await edit("new");
    await dispatch({ kind: "sidechat.close", token: pending.token, discard: true });
    expect(state().sideChatDraft).toBe("new");
    expect(state().activeWorkspaceTabId).toBe(tabId);
    await dispatch({ kind: "workspaceTab.close", tabId });
    await dispatch({
      kind: "sidechat.close",
      token: state().sideClose?.token ?? "",
      discard: true,
    });
    expect(state().sideChatDraft).toBe("");
    expect(state().activeWorkspaceTabId).not.toBe(tabId);
  });
});
describe("Saved turn review", () => {
  const tab: WorkspaceTabDescriptor = {
    id: "saved",
    order: 0,
    title: "README",
    kind: "files",
    targetId: "README.md",
    turn: { sessionId, id: "first", side: "before", line: 4 },
  };
  it("retains the turn, file side and line through storage and detachment", () => {
    const saved = durablePanel({
      workspaceTabs: [
        tab,
        { ...tab, id: "invalid", turn: { id: "invalid" } },
        { ...tab, id: "lost", targetId: undefined },
        { ...tab, id: "bad", kind: "terminal", turn: { sessionId, id: "first" } },
        { ...tab, id: "ambiguous", kind: "diff", turn: { sessionId, id: "first" }, lastTurn: true },
        { ...tab, id: "latest", kind: "diff", turn: undefined, lastTurn: true },
      ],
    });
    expect(saved.workspaceTabs).toMatchObject([
      { id: "saved", turn: tab.turn },
      { id: "latest", lastTurn: true },
    ]);
    expect(parseReviewTarget(detachedReviewTarget(tab))).toMatchObject({
      turn: tab.turn,
      targetId: "README.md",
    });
    expect(parseReviewTarget("solir-turn:broken")).toBeNull();
    expect(parseReviewTarget('solir-turn:{"turn":{},"lastTurn":true}')).toBeNull();
    expect(parseReviewTarget(detachedReviewTarget({ ...tab, targetId: "" }))).toBeNull();
  });
  it("refuses mismatched responses and never reads a live file when a snapshot is unavailable", async ({
    onTestFinished,
  }) => {
    const { graph, dispatch, state, requests, handlers } = await setup();
    onTestFinished(() => graph.dispose());
    let turnId = "older";
    handlers[ClefOp.PROJECT_DIFF] = () =>
      toBinary(
        ProjectDiffResponseSchema,
        create(ProjectDiffResponseSchema, {
          projectId: "project",
          source: "turn",
          turnId,
          snapshot: { relPath: "README.md", content: "Saved content" },
        })
      );
    await dispatch({ kind: "workspaceTab.upsert", tab, activate: true });
    await dispatch({ kind: "review.snapshot", tabId: tab.id });
    expect(state().turnFile?.document.error).toBe("unavailable");
    turnId = "first";
    await dispatch({ kind: "review.snapshot", tabId: tab.id });
    const req = requests(ClefOp.PROJECT_DIFF).at(-1);
    if (!req) throw new Error("Missing snapshot");
    expect(fromBinary(ProjectDiffRequestSchema, req.payload)).toMatchObject({
      source: "turn",
      sessionId,
      turnId: "first",
      snapshotPath: "README.md",
      beforeSnapshot: true,
    });
    expect(state().turnFile?.document).toMatchObject({
      highlightLine: 4,
      content: "Saved content",
    });
    expect(requests(ClefOp.PROJECT_READ_FILE)).toHaveLength(0);
  });
  it("keeps history mutations and local chat choices off the external intent bridge", () => {
    for (const kind of ["sidechat.open", "sidechat.close", "review.snapshot", "history.action"])
      expect(() => parseExternalAppIntent({ kind, action: "send", id: "stale" })).toThrow();
  });
});

it("keeps the loaded version when late undo notifications or older heads arrive", async ({
  onTestFinished,
}) => {
  const { graph, emit, state, dispatch } = await setup();
  onTestFinished(() => graph.dispose());
  await dispatch({ kind: "session.loadBlocks", sessionId, older: true });
  const before = state().blockIdsBySession[sessionId];
  expect(before).toHaveLength(3);
  const publish = (op: SyncDeltaOp, payload: Uint8Array) =>
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.UNSPECIFIED,
        op,
        sessionId,
        payload,
      })
    );
  for (const input of [
    { chatReverted: true, epoch: 7n },
    { gitReverted: true, epoch: 0n },
  ]) {
    publish(
      SyncDeltaOp.SESSION_REVERTED,
      toBinary(
        SessionRevertedPayloadSchema,
        create(SessionRevertedPayloadSchema, { sessionId, ...input, revertedSeq: 1n })
      )
    );
  }
  publish(
    SyncDeltaOp.SESSION_UPDATED,
    toBinary(
      SessionSchema,
      create(SessionSchema, { ...parent, lastSeq: 3n, revision: "superseded" })
    )
  );
  expect(state().blockIdsBySession[sessionId]).toBe(before);
  expect(state().sessions.find((row) => row.id === sessionId)?.revision).toBe("head");
  publish(
    SyncDeltaOp.SESSION_REVERTED,
    toBinary(
      SessionRevertedPayloadSchema,
      create(SessionRevertedPayloadSchema, {
        sessionId,
        epoch: 8n,
        chatReverted: true,
        revertedSeq: 2n,
      })
    )
  );
  expect(state().blockIdsBySession[sessionId]).toBeUndefined();
});
