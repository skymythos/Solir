import { expect, it, vi } from "vite-plus/test";
import {
  ClefOp,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockRole,
  SelectResponseRequestSchema,
  SelectResponseResultSchema,
  create,
  fromBinary,
  toBinary,
} from "@solir/protocol";
import { packPage, parent, sessionId, setup } from "./testSupport/continuity";
import { parseThreadLink, threadLink } from "./types/threadLink";
import { parseExternalAppIntent } from "./index";

it("reads a stable paginated transcript without disturbing the visible page", async ({
  onTestFinished,
}) => {
  const { graph, dispatch, state, pages, host } = await setup();
  onTestFinished(() => graph.dispose());
  const copied = vi.spyOn(host.native.hostUI, "copyToClipboard").mockResolvedValue();
  await dispatch({ kind: "conversation.export", sessionId, action: "copy" });
  expect(copied).toHaveBeenCalledOnce();
  const text = copied.mock.calls[0]![0];
  expect(text).toMatch(
    /^# Notes[\s\S]*original question[\s\S]*original response[\s\S]*next question/u
  );
  expect(pages().slice(1)).toMatchObject([
    { expectedEpoch: 7n, beforeSeq: 0n },
    { expectedEpoch: 7n, beforeSeq: 2n },
  ]);
  expect(state().blockIdsBySession[sessionId]).toEqual(["answer", "current"]);
  expect(state().transcript).toBeUndefined();
});
it("discards canceled, stale or incomplete exports before handoff", async ({ onTestFinished }) => {
  const { graph, dispatch, host, paused, reply, update, requests, state } = await setup();
  onTestFinished(() => graph.dispose());
  const copied = vi.spyOn(host.native.hostUI, "copyToClipboard").mockResolvedValue();
  const op = ClefOp.SESSION_LOAD_BLOCKS;
  paused.add(op);
  const start = () => dispatch({ kind: "conversation.export", sessionId, action: "copy" });
  const finish = () => reply(requests(op).at(-1)!.reqId, packPage());
  const first = start();
  await dispatch({ kind: "conversation.export", sessionId, action: "cancel" });
  finish();
  await first;
  const second = start();
  update("revised");
  finish();
  await second;
  expect(copied).not.toHaveBeenCalled();
  expect(state().transcript).toBeUndefined();
});
it("fetches text payloads only from the active session, excluding credentials and attachment URIs", async ({
  onTestFinished,
}) => {
  const { graph, dispatch, host, handlers } = await setup();
  onTestFinished(() => graph.dispose());
  const copied = vi.spyOn(host.native.hostUI, "copyToClipboard").mockResolvedValue();
  const digest = "a".repeat(64);
  const content = "A".repeat(70_000);
  const read = vi.spyOn(graph.clef, "readBlob").mockResolvedValue(
    new TextEncoder().encode(
      JSON.stringify({
        content,
        attachmentNames: ["/private/home/file.png"],
        unrelated: "never included",
      })
    )
  );
  let owner = sessionId;
  handlers[ClefOp.SESSION_LOAD_BLOCKS] = () =>
    toBinary(
      LoadSessionBlocksResponseSchema,
      create(LoadSessionBlocksResponseSchema, {
        sessionId,
        epoch: 7n,
        revision: "head",
        latestSeq: 4n,
        blocks: [
          {
            sessionId,
            id: "a",
            role: PbStreamBlockRole.USER,
            meta: {
              eventSeq: 1n,
              payloadOffloaded: true,
              attachmentUri: "solir://attachments/" + owner + "/" + digest,
            },
          },
        ],
      })
    );
  const copy = () => dispatch({ kind: "conversation.export", sessionId, action: "copy" });
  await copy();
  expect(read).toHaveBeenCalledWith(sessionId, digest);
  expect(copied.mock.calls[0]![0]).toContain(content);
  expect(copied.mock.calls[0]![0]).toContain("file.png");
  expect(copied.mock.calls[0]![0]).not.toMatch(/never included|solir:|private/u);
  owner = "another";
  await copy();
  expect(read).toHaveBeenCalledOnce();
  expect(copied).toHaveBeenCalledOnce();
});

it("regenerates from a prompt and switches responses without another send", async ({
  onTestFinished,
}) => {
  const { graph, dispatch, state, requests, handlers } = await setup();
  onTestFinished(() => graph.dispose());
  const packet = fromBinary(LoadSessionBlocksResponseSchema, packPage(true));
  const prompt = packet.blocks[0]!;
  Object.assign(prompt.meta!, { responseCount: 2, responseIndex: 1 });
  handlers[ClefOp.SESSION_LOAD_BLOCKS] = () => toBinary(LoadSessionBlocksResponseSchema, packet);
  await dispatch({ kind: "session.loadBlocks", sessionId, force: true });
  const action = {
    kind: "history.select",
    blockId: prompt.id,
    viewKey: state().sessionViewKey,
    step: -1,
  } as const;
  await dispatch({ ...action, step: 1 });
  await dispatch({ ...action, viewKey: "stale" });
  expect(requests(ClefOp.SESSION_SELECT_RESPONSE)).toHaveLength(0);
  handlers[ClefOp.SESSION_SELECT_RESPONSE] = (req) => {
    expect(fromBinary(SelectResponseRequestSchema, req.payload)).toMatchObject({
      promptId: prompt.id,
      eventSeq: 1n,
      responseIndex: 0,
      expectedRevision: "head",
    });
    packet.epoch = 8n;
    packet.revision = "switched";
    prompt.meta!.responseIndex = 0;
    prompt.id = "previous";
    return toBinary(
      SelectResponseResultSchema,
      create(SelectResponseResultSchema, {
        session: { ...parent, epoch: 8n, revision: "switched" },
        promptId: prompt.id,
      })
    );
  };
  await dispatch(action);
  expect(state().findBySession[sessionId]?.hits[0]?.blockId).toBe("previous");
  expect(state().blocksById["previous"]?.meta?.responseIndex).toBe(0);
  expect(state().responsePicking).toEqual({});
  expect(requests(ClefOp.SESSION_SEND)).toHaveLength(0);
  expect(requests(ClefOp.SESSION_REVISE)).toHaveLength(0);
});
it("permits known thread anchors but never remote commands or paths", async ({
  onTestFinished,
}) => {
  const { graph, dispatch, state } = await setup();
  onTestFinished(() => graph.dispose());
  for (const target of [
    "solir://thread/a?run=1",
    "solir://thread/%2Ftmp",
    "solir://thread/x#%2e%2e",
    "solir://thread/s#bad%2Fpath",
    "solir://user@thread/id",
  ])
    expect(parseThreadLink(target)).toBeNull();
  const href = threadLink(sessionId, "answer");
  await dispatch({ kind: "conversation.open", href });
  expect(state().findBySession[sessionId]?.hits[0]?.blockId).toBe("answer");
  await dispatch({ kind: "conversation.find", action: "stale", sessionId, blockId: "older" });
  expect(state().findBySession[sessionId]?.hits[0]?.blockId).toBe("answer");
  await dispatch({ kind: "conversation.find", action: "stale", sessionId, blockId: "answer" });
  expect(state().findBySession[sessionId]).toBeUndefined();
  await dispatch({ kind: "conversation.open", href: "solir://thread/unknown" });
  expect(state().activeSessionId).toBe(sessionId);
  for (const kind of ["conversation.open", "conversation.export", "history.select"])
    expect(() => parseExternalAppIntent({ kind, href })).toThrow();
});
