import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  encodeProtoFrame,
  FRAME_KIND,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  SessionSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toBinary,
} from "@solir/protocol";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { parent, sessionId, setup } from "../testSupport/continuity";

const source = { ...parent, model: "base", effort: "low" };
const side = { ...source, id: "side", parentSessionId: sessionId, sideChat: true };
const sibling = { ...source, id: "sibling" };
const chosen = { model: "next", effort: "high" };
const initial = { model: "base", effort: "low" };
const draft = { selectedModel: "base", selectedEffort: "low", composerDraft: "unsent" };
const kind = "history.action";

function bootstrap() {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      sessions: [source, sibling, side],
      projects: [{ id: source.projectId, dir: "/project", name: "Demo" }],
      clis: [
        {
          id: "codex",
          enabled: true,
          found: true,
          models: ["base", "next"],
          effortLevels: ["low", "high"],
        },
        { id: "claude", enabled: true, found: true, models: ["foreign"], defaultModel: "foreign" },
      ],
    })
  );
}

async function conversation() {
  const env = await setup({ [ClefOp.SESSION_BOOTSTRAP]: bootstrap });
  onTestFinished(() => env.graph.dispose());
  const { state, dispatch, emit } = env;
  const review = async (action: "edit" | "retry") => {
    await dispatch({ kind, action, blockId: "current" });
    const item = state().historyActions[sessionId];
    if (!item) throw new Error("Missing history review");
    return item.id;
  };
  const select = async () => {
    await dispatch({ kind: "nav.setModel", model: chosen.model });
    await dispatch({ kind: "nav.setEffort", effort: chosen.effort });
  };
  const update = (sid: string, op: SyncDeltaOp, payload: Uint8Array) =>
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        sessionId: sid,
        topic: SyncTopic.UNSPECIFIED,
        op,
        payload,
      })
    );
  const restrict = (target: typeof source) =>
    update(
      target.id,
      SyncDeltaOp.SESSION_UPDATED,
      toBinary(
        SessionSchema,
        create(SessionSchema, { ...target, agentCapabilities: { models: ["base"] } })
      )
    );
  await dispatch({ kind: "composer.seedDraft", text: "unsent" });
  return { ...env, review, select, update, restrict };
}

describe("Model delivery on history revisions", () => {
  it("discards tentative choices on cancel and rejects late events after reopening", async () => {
    const { review, state, dispatch, revisions } = await conversation();
    const id = await review("retry");
    const choose = { kind, action: "model", id, ...chosen } as const;
    await dispatch(choose);
    expect(state().historyActions[sessionId]?.retrySelection).toEqual(chosen);
    expect(state()).toMatchObject(draft);
    await dispatch({ kind, action: "cancel", id });
    expect(state().historyActions[sessionId]).toBeUndefined();
    const reopened = await review("retry");
    await dispatch(choose);
    await dispatch({ kind, action: "send", id });
    expect(state().historyActions[sessionId]).toMatchObject({
      id: reopened,
      retrySelection: initial,
    });
    expect(state()).toMatchObject(draft);
    expect(revisions()).toEqual([]);
  });

  it("never leaks the pending retry into another session or accepts its stale controls", async () => {
    const { review, state, dispatch, revisions } = await conversation();
    const id = await review("retry");
    await dispatch({ kind, action: "model", id, ...chosen });
    await dispatch({ kind: "session.select", sessionId: sibling.id });
    await dispatch({ kind: "composer.seedDraft", text: "other draft" });
    await dispatch({ kind, action: "send", id });
    await dispatch({ kind, action: "model", id, ...initial });
    await dispatch({ kind, action: "cancel", id });
    expect(state().historyActions[sibling.id]).toBeUndefined();
    expect(state()).toMatchObject({
      ...draft,
      activeSessionId: sibling.id,
      composerDraft: "other draft",
    });
    await dispatch({ kind: "session.select", sessionId });
    expect(state()).toMatchObject(draft);
    expect(state().historyActions[sessionId]).toMatchObject({ id, retrySelection: chosen });
    expect(revisions()).toEqual([]);
  });

  it.each(["retry", "edit"] as const)(
    "delivers the same-provider choice once on %s",
    async (action) => {
      const { review, state, dispatch, select, revisions } = await conversation();
      if (action === "retry") await select();
      const id = await review(action);
      if (action === "edit") {
        await select();
        await dispatch({ kind, action: "change", id, text: "Edited" });
        await dispatch({ kind, action: "model", id, ...initial });
      }
      const send = () => dispatch({ kind, action: "send", id });
      await Promise.all([send(), send()]);
      const prompts = { retry: "next question", edit: "Edited" };
      expect(revisions()).toMatchObject([
        {
          ...chosen,
          sessionId,
          toolId: source.toolId,
          keepResponses: action === "retry",
          prompt: prompts[action],
          workspaceMode: "write",
          replaceBlockId: "current",
        },
      ]);
      expect(state().composerDraft).toBe(draft.composerDraft);
    }
  );

  it.each(["retry", "edit"] as const)("keeps a foreign runtime out of %s", async (action) => {
    const { review, dispatch, state, revisions } = await conversation();
    await dispatch({ kind: "nav.setCli", cli: "claude" });
    const id = await review(action);
    await dispatch({ kind, action: "model", id, ...chosen });
    await dispatch({ kind, action: "send", id });
    expect(revisions()).toMatchObject([{ ...initial, sessionId, toolId: source.toolId }]);
    expect(state()).toMatchObject({ selectedCli: "claude", selectedModel: "foreign" });
  });

  it("retains the original runtime boundary if the composer switches during review", async () => {
    const { review, dispatch, revisions, state } = await conversation();
    const id = await review("retry");
    await dispatch({ kind, action: "model", id, ...chosen });
    await dispatch({ kind: "nav.setCli", cli: "claude" });
    await dispatch({ kind, action: "send", id });
    expect(revisions()).toMatchObject([{ ...initial, toolId: source.toolId }]);
    expect(state()).toMatchObject({ selectedCli: "claude", selectedModel: "foreign" });
  });

  it.each(["retry", "edit"] as const)(
    "rechecks model availability on %s and permits correction",
    async (action) => {
      const { review, dispatch, state, revisions, restrict, select } = await conversation();
      await select();
      const id = await review(action);
      restrict(source);
      await dispatch({ kind, action: "send", id });
      expect(revisions()).toEqual([]);
      expect(state().historyActions[sessionId]).toMatchObject({ id, pending: false });
      expect(state().composerDraft).toBe(draft.composerDraft);
      if (action === "retry") await dispatch({ kind, action: "model", id, ...initial });
      if (action === "edit") await dispatch({ kind: "nav.setModel", model: "base" });
      await dispatch({ kind, action: "send", id });
      expect(revisions()).toMatchObject([{ model: "base", sessionId }]);
    }
  );

  it("does not start coordination when retrying an ordinary turn", async () => {
    const { review, dispatch, state, revisions } = await conversation();
    await dispatch({ kind: "composer.setMode", mode: "coordinate" });
    expect(state().composerMode).toBe("coordinate");
    const id = await review("retry");
    await dispatch({ kind, action: "send", id });
    expect(revisions()).toMatchObject([{ workspaceMode: "read", threadStarts: [] }]);
  });

  it.each(["retry", "edit"] as const)(
    "keeps side %s and its capability checks local",
    async (action) => {
      const { state, graph, update, revisions, restrict, handlers, dispatch } =
        await conversation();
      const binding = graph.sideChat?.(side.id);
      if (!binding) throw new Error("Missing side chat");
      const send = binding.dispatcher.dispatch;
      const blockId = "side-question";
      const question = create(StreamBlockSchema, {
        id: blockId,
        sessionId: side.id,
        role: PbStreamBlockRole.USER,
        kind: PbStreamBlockKind.TEXT,
        content: "Question",
        meta: { eventSeq: 4n },
      });
      handlers[ClefOp.SESSION_LOAD_BLOCKS] = () =>
        toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: side.id,
            blocks: [question],
            epoch: side.epoch,
            revision: side.revision,
            latestSeq: side.lastSeq,
          })
        );
      await dispatch({ kind: "session.loadBlocks", sessionId: side.id });
      expect(binding.getState().blocksById[blockId]).toMatchObject({ sessionId: side.id });
      await send({ kind: "composer.seedDraft", text: "side draft" });
      await send({ kind: "nav.setModel", model: "next" });
      await send({ kind: "nav.setEffort", effort: "high" });
      await send({ kind, action, blockId });
      const id = binding.getState().historyActions[side.id]?.id;
      if (!id) throw new Error("Missing side review");
      restrict(side);
      await send({ kind, action: "send", id });
      expect(revisions()).toEqual([]);
      update(
        side.id,
        SyncDeltaOp.SESSION_UPDATED,
        toBinary(SessionSchema, create(SessionSchema, side))
      );
      await send({ kind, action: "send", id });
      expect(revisions()).toMatchObject([
        { ...chosen, sessionId: side.id, replaceBlockId: blockId },
      ]);
      expect(state()).toMatchObject(draft);
      expect(binding.getState().composerDraft).toBe("side draft");
    }
  );
});
