import { describe, expect, it } from "vite-plus/test";
import {
  ClefOp,
  create,
  fromBinary,
  SessionSearchResponseSchema,
  toBinary,
  type StreamBlock,
  type SessionSummary,
  LoadSessionBlocksResponseSchema,
  LoadSessionBlocksRequestSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
} from "@solir/protocol";
import { sessionId, setup } from "./testSupport/continuity";
import { restoreDraft } from "./state/draftStorage";
import { blockResources, collectResources } from "./state/conversationResources";
import {
  browserReference,
  chatExcerpt,
  draftPrompt,
  mentionSessions,
  restoreReferences,
  MAX_REFERENCE_LENGTH,
} from "./state/composerReferences";
import { createObjectGraph } from "./index";
const block: StreamBlock = {
  id: "answer",
  sessionId,
  content: "",
  role: "assistant",
  kind: "text",
  createdAt: "2026-01-01",
  meta: { turnId: "t", eventSeq: 3 },
};
const file = { kind: "file", id: "file:path", label: "path", text: "@path" } as const;
const paste = { kind: "paste", id: "paste:1", label: "", text: "one\n\ntwo" } as const;
describe("Scoped composer references", () => {
  it("stores visible context with its draft and refuses a late edit from another view", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, host } = await setup();
    onTestFinished(() => graph.dispose());
    const viewKey = state().sessionViewKey;
    const initial = {
      kind: "composer.references",
      viewKey,
      nonce: state().composerDraftNonce,
      references: [file, paste],
      text: "Compare",
    } as const;
    await dispatch(initial);
    await dispatch({ ...initial, text: "Old", references: [] });
    expect(draftPrompt(state().composerDraft, state().composerReferences)).toBe(
      "Compare\n\n@path\n\none\n\ntwo"
    );
    const saved = restoreDraft({ windowId: "main", storage: host.native.storage }, viewKey);
    expect(saved).toMatchObject({ composerDraft: "Compare", composerReferences: [file, paste] });
    expect(
      restoreDraft({ windowId: "other", storage: host.native.storage }, viewKey)
    ).toBeUndefined();
    await dispatch({
      kind: "session.forkAtTurn",
      sessionId,
      upToSeq: 2,
      worktreeMode: "same_worktree",
    });
    expect(state().activeSessionId).not.toBe(sessionId);
    expect(state().composerReferences).toEqual([]);
    await dispatch({ kind: "session.select", sessionId });
    expect(state().composerReferences).toEqual([file, paste]);
    const next = createObjectGraph(host);
    onTestFinished(() => next.dispose());
    await next.dispatcher.dispatch({ kind: "session.bootstrap" });
    await next.dispatcher.dispatch({ kind: "session.select", sessionId });
    expect(next.getState().composerReferences).toEqual([file, paste]);
    await next.dispatcher.dispatch({ kind: "composer.seedDraft", text: "another task" });
    expect(next.getState().composerReferences).toEqual([]);
  });
  it("keeps pasted commands inert and restores only bounded known references", () => {
    const refs = restoreReferences([
      file,
      paste,
      paste,
      null,
      { ...file, id: "tool:other", kind: "run" },
      { ...paste, id: "huge", text: "x".repeat(MAX_REFERENCE_LENGTH + 1) },
    ]);
    expect(refs).toEqual([file, paste]);
    expect(draftPrompt("", [{ ...paste, text: "/verify" }])).toBe("Pasted text\n\n/verify");
    expect(draftPrompt("", [paste])).toBe("one\n\ntwo");
    expect(restoreReferences(Array.from({ length: 33 }, () => file))).toEqual([]);
    expect(browserReference("https://user:pass@example.org/")).toBe("");
    expect(browserReference("file:///tmp/note")).toBe("");
    expect(browserReference("https://example.org/docs?a=b#x")).toBe("https://example.org/docs");
  });
  it("limits chat choices by host and project, excerpts only visible conversation text", async ({
    onTestFinished,
  }) => {
    const { graph, state } = await setup();
    onTestFinished(() => graph.dispose());
    const active = state().sessions[0];
    if (!active) throw new Error("Missing session");
    const chat: SessionSummary = { ...active, id: "sibling", title: "Other chat" };
    const sessions = [
      active,
      chat,
      { ...chat, id: "elsewhere", projectId: "other" },
      { ...chat, id: "archived", archived: true },
      { ...chat, id: "ssh", sshHostId: "elsewhere" },
      { ...chat, id: "remote", executionEnv: "remote" as const },
    ];
    expect(mentionSessions({ ...state(), sessions })).toEqual([chat]);
    const text = chatExcerpt(chat, ["a", "b", "c", "d"], {
      a: { ...block, sessionId: chat.id, role: "user", content: "Visible" },
      b: { ...block, sessionId: chat.id, kind: "diff", content: "Changes" },
      c: { ...block, content: "Unrelated" },
      d: { ...block, sessionId: chat.id, content: "Reply" },
    });
    expect(text).toBe('Chat excerpt "Other chat":\nuser: Visible\n\nassistant: Reply');
  });
});
describe("Workbench activity", () => {
  it("groups sources, artifacts and tool events without private links or unfinished results", () => {
    const content =
      "[Manual](https://example.org/guide) [Again](https://example.org/guide) [PR](https://github.com/org/app/pull/31) [Preview](http://localhost:3333/ui) [Slides](./report.pdf#page=2) ![Chart](plot.png) [private](https://me:sensitive@example.org/) [skip](../file.md)";
    const rows = blockResources({ ...block, content });
    const diff: StreamBlock = {
      ...block,
      kind: "diff",
      meta: { filePath: "README.md", turnId: "t" },
    };
    const groups = collectResources([...rows, ...blockResources(diff)]);
    expect(groups.sources.map((x) => x.title)).toEqual(["Manual"]);
    expect(groups.outputs.map((x) => x.kind)).toEqual([
      "pull-request",
      "site",
      "document",
      "image",
      "file",
    ]);
    expect(groups.sources[0]).toMatchObject({ turnId: "t", blockId: block.id, eventSeq: 3 });
    expect(blockResources({ ...block, content, role: "user" })).toEqual([]);
    expect(blockResources({ ...block, content, streaming: true })).toEqual([]);
    expect(blockResources({ ...diff, meta: { ...diff.meta, isError: true } })).toEqual([]);
    expect(blockResources({ ...diff, meta: { ...diff.meta, toolKind: "delete" } })).toEqual([]);
  });
  it("pages old sources without altering the current transcript or its cursor", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, handlers, requests } = await setup();
    onTestFinished(() => graph.dispose());
    const before = state().blockIdsBySession[sessionId];
    const op = ClefOp.SESSION_LOAD_BLOCKS;
    handlers[op] = () =>
      toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, {
          sessionId,
          epoch: 7n,
          blocks: [
            {
              id: "link",
              sessionId,
              kind: PbStreamBlockKind.TEXT,
              role: PbStreamBlockRole.ASSISTANT,
              content: "[Guide](https://example.org/guide)",
              meta: { eventSeq: 1n },
            },
          ],
        })
      );
    await dispatch({ kind: "conversation.resources" });
    await dispatch({ kind: "conversation.resources" });
    expect(
      requests(op).map((r) => fromBinary(LoadSessionBlocksRequestSchema, r.payload))
    ).toMatchObject([
      { resourcesOnly: false },
      { resourcesOnly: true, beforeSeq: 2n, expectedEpoch: 7n },
    ]);
    expect(state().resourcesBySession[sessionId]).toMatchObject({
      cursor: 0,
      rows: [{ group: "sources", blockId: "link", eventSeq: 1 }],
    });
    expect(state().historyBySession[sessionId]?.cursor).toBe(2);
    expect(state().blockIdsBySession[sessionId]).toBe(before);
  });
  it("discards stale history results after a query is cleared and retyped", async ({
    onTestFinished,
  }) => {
    const { graph, state, dispatch, paused, reply, requests } = await setup();
    onTestFinished(() => graph.dispose());
    const op = ClefOp.SESSION_SEARCH;
    paused.add(op);
    const search = () => dispatch({ kind: "session.search", query: "duplicate" });
    const answer = (n: number, blockId: string) =>
      reply(
        requests(op)[n]?.reqId ?? "",
        toBinary(
          SessionSearchResponseSchema,
          create(SessionSearchResponseSchema, { hits: [{ sessionId, blockId }] })
        )
      );
    const first = search();
    await dispatch({ kind: "session.search", query: "" });
    const second = search();
    answer(0, "old");
    await first;
    expect(state().sessionSearchHits).toEqual([]);
    expect(state().sessionSearchBusy).toBe(true);
    answer(1, "new");
    await second;
    expect(state().sessionSearchHits).toMatchObject([{ blockId: "new" }]);
    expect(state().sessionSearchBusy).toBe(false);
  });
});
