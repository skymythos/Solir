import { describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  CoordinationSettingsResponseSchema,
  create,
  encodeProtoFrame,
  PbExecutionEnvironment,
  FRAME_KIND,
  fromBinary,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  SendPromptRequestSchema,
  SessionQueueListResponseSchema,
  SessionQueueUpsertRequestSchema,
  SessionSchema,
  SessionSteerRequestSchema,
  StopSessionRequestSchema,
  StreamBlockSchema,
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toBinary,
  TurnEventSchema,
} from "@solir/protocol";
import {
  projectThreads,
  currentAssignment,
  compatibleAssignments,
  visibleProjectThreadId,
  readyToStart,
  localProjectMain,
  parseExternalAppIntent,
} from "../index";
import { setup, sessionId, parent } from "../testSupport/continuity";
import { changePreference, preferenceServer } from "../testSupport/threadPreferences";

const toolId = "codex";
const projectId = "project";
const childId = "task-one";
const source = { ...parent, worktreeMode: "", worktreePath: "", model: "base", effort: "low" };
const child = { ...source, id: childId, parentSessionId: sessionId, title: "Data path" };
const pending = SubagentStatus.PENDING;
const completed = SubagentStatus.COMPLETED;

function bootstrap() {
  return toBinary(
    BootstrapResponseSchema,
    create(BootstrapResponseSchema, {
      daemonEpoch: 1n,
      clis: [
        {
          id: toolId,
          found: true,
          enabled: true,
          models: ["base", "other"],
          effortLevels: ["low", "high"],
        },
      ],
      sessions: [
        source,
        child,
        { ...child, id: "other-project", projectId: "other" },
        { ...child, id: "remote", executionEnv: PbExecutionEnvironment.REMOTE },
        { ...child, id: "archived", archived: true },
        { ...child, id: "sibling", parentSessionId: "elsewhere" },
      ],
      projects: [
        { id: projectId, dir: "/repo", name: "Project", mainSessionId: sessionId, isGitRepo: true },
      ],
    })
  );
}

async function project(desktop = false) {
  const env = await setup({ [ClefOp.SESSION_BOOTSTRAP]: bootstrap }, desktop);
  onTestFinished(() => env.graph.dispose());
  const { emit, state, requests, dispatch } = env;
  const viewKey = state().sessionViewKey;
  const update = (op: SyncDeltaOp, payload: Uint8Array, sid = sessionId) =>
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.UNSPECIFIED,
        op,
        sessionId: sid,
        payload,
      })
    );
  const suggest = (
    id: string,
    runId = "first",
    {
      status = pending,
      childSessionId = "",
      childRunId = "",
      targetSessionId = "",
      epoch = source.epoch,
    }: {
      status?: SubagentStatus;
      childSessionId?: string;
      childRunId?: string;
      targetSessionId?: string;
      epoch?: bigint;
    } = {}
  ) =>
    update(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          id,
          runId,
          toolId,
          parentSessionId: sessionId,
          childSessionId,
          role: "Inspect " + id,
          prompt: "Report " + id,
          model: "base",
          status,
          proposal: {
            epoch,
            requestRunId: runId || "first",
            effort: "low",
            childRunId,
            targetSessionId,
          },
        })
      )
    );
  const start = (...ids: string[]) => dispatch({ kind: "project.startThreads", viewKey, ids });
  const pane = (id: string) => dispatch({ kind: "project.threads", pane: "threads", viewKey, id });
  const submissions = () =>
    requests(ClefOp.SESSION_SEND).map((req) => fromBinary(SendPromptRequestSchema, req.payload));
  return { ...env, viewKey, update, suggest, start, pane, submissions };
}

describe("local project conversation", () => {
  it("projects the actual edit delivery even when the runtime reports successful exit", async () => {
    const { state, suggest, update, pane, dispatch, viewKey } = await project();
    const run = { sessionId: childId, runId: "first-edit", status: "done", acceptedSeq: 9n };
    suggest("edit", "request", {
      status: completed,
      childSessionId: childId,
      childRunId: run.runId,
    });
    update(
      SyncDeltaOp.TURN_COMPLETED,
      toBinary(TurnEventSchema, create(TurnEventSchema, run)),
      childId
    );
    const activity = {
      id: childId,
      parentSessionId: sessionId,
      childSessionId: childId,
      runId: run.runId,
      status: SubagentStatus.FAILED,
      expectsChanges: true,
      deliveryError: "No file changes to review",
      emptyDelivery: true,
    };
    update(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(SubagentActivitySchema, create(SubagentActivitySchema, activity))
    );
    const rows = () => projectThreads(state());
    expect(rows()[0]).toMatchObject({
      status: "no_changes",
      activity: { deliveryError: activity.deliveryError },
    });
    await pane("edit");
    await dispatch({ kind: "project.returnThread", id: "edit", viewKey });
    expect(state().composerDraft).toBe("");
    update(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          ...activity,
          status: completed,
          deliveryError: "",
          emptyDelivery: false,
          changedFiles: ["main.go"],
        })
      )
    );
    expect(rows()[0]?.status).toBe("review");
    update(
      SyncDeltaOp.TURN_COMPLETED,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, {
          ...run,
          acceptedSeq: 12n,
          runId: "replacement",
        })
      ),
      childId
    );
    expect(rows()[0]?.status).toBe("continued");
    expect(currentAssignment(rows(), "edit")?.status).toBe("inspect");
  });

  it("keeps a rejected selection and binds the exact larger batch to the refreshed policy", async () => {
    const { handlers, state, suggest, start, dispatch, viewKey, submissions } = await project(true);
    let revision = "policy-1";
    let active = 1;
    handlers[ClefOp.COORDINATION_SETTINGS] = () => {
      const limits = { suggestions: 4, starts: 3, concurrency: 3, waves: 5, repairs: 0 };
      return toBinary(
        CoordinationSettingsResponseSchema,
        create(CoordinationSettingsResponseSchema, {
          projectId,
          revision,
          active,
          effective: limits,
          overrides: {},
          inherited: limits,
          ceiling: limits,
        })
      );
    };
    const ids = ["read", "edit", "test"];
    for (const id of ids) {
      suggest(id);
      await dispatch({ kind: "project.selectThread", viewKey, id, selected: true });
    }
    await dispatch({ kind: "project.coordinationRefresh", projectId });
    await start(...ids);
    expect(submissions()).toHaveLength(0);
    expect(state().projectThreads.selectedStarts).toEqual(ids);
    revision = "policy-2";
    active = 0;
    await dispatch({ kind: "project.coordinationRefresh", projectId });
    await dispatch({
      kind: "project.startThreads",
      viewKey,
      ids,
      coordinationRevision: "policy-1",
    });
    expect(submissions()).toHaveLength(0);
    expect(state().projectThreads.selectedStarts).toEqual(ids);
    await start(...ids);
    expect(submissions()).toMatchObject([
      {
        coordinationRevision: revision,
        threadStarts: ids.map((proposalId) => ({ proposalId })),
      },
    ]);
    expect(state().projectThreads.selectedStarts).toEqual([]);
    expect(() =>
      parseExternalAppIntent({ kind: "project.selectThread", viewKey, id: "edit", selected: true })
    ).toThrow();
  });

  it("keeps the original prompt and uses the model chosen when confirming a retry", async () => {
    const { state, dispatch, revisions } = await project();
    await dispatch({ kind: "history.action", action: "retry", blockId: "answer" });
    const id = state().historyActions[sessionId]?.id;
    if (!id) throw new Error("Missing retry confirmation");
    await dispatch({ kind: "history.action", action: "model", id, model: "other", effort: "high" });
    expect(state()).toMatchObject({ selectedModel: "base", selectedEffort: "low" });
    expect(revisions()).toHaveLength(0);
    await dispatch({ kind: "history.action", action: "send", id });
    expect(state()).toMatchObject({ selectedModel: "base", selectedEffort: "low" });
    expect(revisions()).toMatchObject([
      {
        toolId,
        model: "other",
        effort: "high",
        workspaceMode: "read",
        keepResponses: true,
        replaceBlockId: "question",
        prompt: "original question",
        attachments: ["inputs/image.png"],
      },
    ]);
  });

  it.each(["edit", "retry"] as const)(
    "uses the embedded thread model on %s without touching the parent review",
    async (action) => {
      const { state, dispatch, revisions, handlers, graph, pane } = await project();
      const kind = "history.action";
      const blockId = "child-question";
      handlers[ClefOp.SESSION_LOAD_BLOCKS] = () =>
        toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: childId,
            epoch: child.epoch,
            revision: child.revision,
            latestSeq: child.lastSeq,
            blocks: [
              {
                id: blockId,
                sessionId: childId,
                role: PbStreamBlockRole.USER,
                kind: PbStreamBlockKind.TEXT,
                content: "Child",
                meta: { eventSeq: 4n },
              },
            ],
          })
        );
      await dispatch({ kind: "session.loadBlocks", sessionId: childId });
      await pane(childId);
      const target = graph.sideChat?.(childId);
      if (!target) throw new Error("Missing project thread");
      await dispatch({ kind, action: "retry", blockId: "current" });
      const parentReview = state().historyActions[sessionId];
      if (!parentReview) throw new Error("Missing main review");
      const send = target.dispatcher.dispatch;
      await send({ kind: "composer.seedDraft", text: "Child draft" });
      await send({ kind: "nav.setModel", model: "other" });
      await send({ kind: "nav.setEffort", effort: "high" });
      await send({ kind, action, blockId });
      const id = state().historyActions[childId]?.id;
      if (!id) throw new Error("Missing thread review");
      await send({ kind, action: "send", id: parentReview.id });
      await dispatch({ kind, action: "send", id });
      expect(revisions()).toEqual([]);
      await send({ kind, action: "send", id });
      expect(revisions()).toMatchObject([
        {
          sessionId: childId,
          toolId,
          model: "other",
          effort: "high",
          workspaceMode: "read",
          threadStarts: [],
          keepResponses: action === "retry",
          replaceBlockId: blockId,
        },
      ]);
      expect(state().historyActions[sessionId]).toEqual(parentReview);
      expect(state()).toMatchObject({ selectedModel: "base", selectedEffort: "low" });
      expect(target.getState().composerDraft).toBe("Child draft");
    }
  );

  it("rejects simultaneous reuse and preserves the current assignment when opening an old card", async () => {
    const { state, suggest, start, update, submissions } = await project();
    suggest("A", "first", { targetSessionId: childId });
    suggest("B", "first", { targetSessionId: childId });
    expect(compatibleAssignments(projectThreads(state()).filter((r) => r.suggestion))).toBe(false);
    await start("A", "B");
    expect(submissions()).toHaveLength(0);
    suggest("B", "first", { childSessionId: childId, status: completed, childRunId: "child-old" });
    suggest("A", "first", { childSessionId: childId, status: completed, childRunId: "child-now" });
    update(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          id: childId,
          childSessionId: childId,
          parentSessionId: sessionId,
          status: SubagentStatus.RUNNING,
          runId: "child-now",
        })
      )
    );
    const rows = projectThreads(state());
    expect(rows.find((r) => r.id === "B")?.status).toBe("continued");
    expect(currentAssignment(rows, "B")).toMatchObject({
      id: "A",
      status: "running",
      title: "Inspect A",
    });
  });

  it("updates one automatic thread with its parent turn history after replay", async () => {
    const { state, update, pane } = await project();
    const replay = (runId: string, requestRunIds: string[]) =>
      update(
        SyncDeltaOp.SUBAGENT_UPDATED,
        toBinary(
          SubagentActivitySchema,
          create(SubagentActivitySchema, {
            id: childId,
            parentSessionId: sessionId,
            childSessionId: childId,
            toolId,
            runId,
            requestRunIds,
            status: SubagentStatus.RUNNING,
          })
        )
      );
    replay("worker-one", ["parent-one"]);
    await pane(childId);
    replay("worker-two", ["parent-one", "parent-two"]);
    replay("worker-two", ["parent-one", "parent-two"]);
    const rows = projectThreads(state());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.requestRunId).toBe("parent-two");
    expect(rows[0]?.activity?.requestRunIds).toEqual(["parent-one", "parent-two"]);
    expect(visibleProjectThreadId(state())).toBe(childId);
  });
  it("binds every assignment to the same child without moving either draft", async () => {
    const { graph, state, dispatch, suggest, pane, submissions, viewKey } = await project();
    suggest("one", "first", { status: completed, childSessionId: childId, childRunId: "old" });
    await pane("one");
    expect(state().projectThreads.selectedId).toBe(childId);
    const target = graph.sideChat?.(childId);
    if (!target) throw new Error("Missing child");
    await dispatch({ kind: "composer.edit", viewKey, text: "Keep main" });
    await target.dispatcher.dispatch({ kind: "composer.seedDraft", text: "Keep worker" });
    suggest("two", "second", { status: completed, childSessionId: childId, childRunId: "next" });
    for (const id of ["one", "two", childId]) {
      await pane(id);
      expect(visibleProjectThreadId(state())).toBe(childId);
      expect(
        currentAssignment(projectThreads(state()), state().projectThreads.selectedId)?.id
      ).toBe("two");
      expect(state().composerDraft).toBe("Keep main");
      expect(target.getState().composerDraft).toBe("Keep worker");
    }
    expect(submissions()).toHaveLength(0);
  });

  it("ends the child binding outside chat and restores the selected thread on return", async () => {
    const { graph, state, dispatch, pane, submissions, suggest, start, viewKey } = await project();
    suggest("late");
    await pane(childId);
    const binding = graph.sideChat?.(childId);
    if (!binding) throw new Error("Missing project thread");
    expect(visibleProjectThreadId(state())).toBe(childId);
    await dispatch({ kind: "nav.setTab", tab: "settings" });
    expect(visibleProjectThreadId(state())).toBeUndefined();
    await pane("late");
    await dispatch({ kind: "project.threadOptions", viewKey, model: "other", effort: "high" });
    await start("late");
    expect(state().coordinationSettings?.newThreads).toBeUndefined();
    await binding.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: childId,
      cli: toolId,
      prompt: "hidden",
      idempotencyKey: "after-tab",
    });
    expect(submissions()).toHaveLength(0);
    await dispatch({ kind: "nav.setTab", tab: "chat" });
    expect(visibleProjectThreadId(state())).toBe(childId);
  });

  it("prevents nested conversations only inside the project pane and opens the same draft in full", async () => {
    const { state, graph, dispatch, pane, forks, submissions, handlers } = await project();
    await pane(childId);
    const target = graph.sideChat?.(childId);
    if (!target) throw new Error("Missing target");
    const childDispatch = target.dispatcher.dispatch;
    expect(target.getState().embeddedProjectThread).toBe(true);
    handlers[ClefOp.SESSION_QUEUE_LIST] = () =>
      toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, {
          sessionId: childId,
          items: [{ id: "queued", sessionId: childId, prompt: "Check this later" }],
        })
      );
    await childDispatch({ kind: "session.queueList", sessionId: childId });
    await childDispatch({ kind: "composer.seedDraft", text: "Review this function" });
    await childDispatch({ kind: "nav.setModel", model: "other" });
    await childDispatch({ kind: "nav.setEffort", effort: "high" });
    await childDispatch({ kind: "history.action", action: "fork" });
    expect(state().historyActions[childId]).toBeUndefined();
    await childDispatch({ kind: "session.forkAtTurn", sessionId: childId, upToSeq: 4 });
    await childDispatch({ kind: "sidechat.open", prompt: "Do not fork" });
    await childDispatch({ kind: "sidechat.open", queueItemId: "queued" });
    await childDispatch({
      kind: "sidechat.send",
      prompt: "Do not send",
      idempotencyKey: "outside",
    });
    await childDispatch({ kind: "ui.toggleSideChat" });
    await childDispatch({ kind: "ui.setWorkbenchTab", tab: "sidechat" });
    await childDispatch({ kind: "ui.toggleWorkbench", tab: "sidechat" });
    await childDispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "hidden", title: "Hidden", kind: "sidechat", order: 1 },
    });
    expect(forks()).toHaveLength(0);
    expect(submissions()).toHaveLength(0);
    expect(state().activeSessionId).toBe(sessionId);
    expect(state().queuedBySession[childId]).toMatchObject([{ id: "queued", uncertain: false }]);
    expect(state().workspaceTabs.some((tab) => tab.kind === "sidechat")).toBe(false);
    expect(target.getState().workspaceTabs.some((tab) => tab.kind === "sidechat")).toBe(false);

    await dispatch({ kind: "session.select", sessionId: childId });
    await childDispatch({ kind: "nav.setModel", model: "base" });
    expect(state().embeddedProjectThread).toBeUndefined();
    expect(state()).toMatchObject({
      activeSessionId: childId,
      composerDraft: "Review this function",
      selectedModel: "other",
      selectedEffort: "high",
    });
    await dispatch({ kind: "history.action", action: "fork" });
    const action = state().historyActions[childId];
    expect(action?.mode).toBe("fork");
    await dispatch({ kind: "history.action", action: "cancel", id: action?.id });
    await dispatch({ kind: "sidechat.open" });
    expect(forks()).toMatchObject([{ sessionId: childId, worktreeMode: "side_chat" }]);
    const side = graph.sideChat?.("child-1");
    expect(side?.getState().embeddedProjectThread).toBe(false);
    expect(state().activeSessionId).toBe(childId);
    expect(submissions()).toHaveLength(0);
  });

  it("sends, steers and stops only the visible project thread", async () => {
    const { graph, pane, submissions, requests, update, state } = await project();
    await pane(childId);
    const target = graph.sideChat?.(childId);
    if (!target) throw new Error("Missing target");
    const send = target.dispatcher.dispatch;
    await send({
      kind: "chat.send",
      sessionId: childId,
      prompt: "Check the parser",
      cli: toolId,
      idempotencyKey: "ask",
    });
    expect(submissions()).toMatchObject([{ sessionId: childId, prompt: "Check the parser" }]);
    const run = {
      sessionId: childId,
      toolId,
      runId: "run",
      acceptedSeq: 2n,
      status: "running",
      model: "base",
      effort: "low",
    };
    update(
      SyncDeltaOp.TURN_STARTED,
      toBinary(TurnEventSchema, create(TurnEventSchema, run)),
      childId
    );
    const follow = {
      kind: "session.steer",
      sessionId: childId,
      expectedRunId: run.runId,
      prompt: "Focus on errors",
      fromComposer: true,
    } as const;
    await send({ ...follow, sessionId, idempotencyKey: "wrong" });
    await send({ ...follow, idempotencyKey: "right" });
    await send({ kind: "chat.stop" });
    const expected = { sessionId: childId, expectedRunId: run.runId };
    expect(
      requests(ClefOp.SESSION_STEER).map((r) => fromBinary(SessionSteerRequestSchema, r.payload))
    ).toMatchObject([{ ...expected, prompt: follow.prompt }]);
    expect(
      requests(ClefOp.SESSION_STOP).map((r) => fromBinary(StopSessionRequestSchema, r.payload))
    ).toMatchObject([expected]);
    expect(state().activeSessionId).toBe(sessionId);
    expect(state().isStreaming).toBe(false);
  });

  it("suggests only from the current local project main and keeps foreign threads inaccessible", async () => {
    const { state, graph, dispatch, submissions } = await project();
    expect(localProjectMain(state())?.id).toBe(sessionId);
    expect(state().composerMode).toBe("workspace");
    await dispatch({ kind: "composer.setMode", mode: "propose" });
    expect(state().composerMode).toBe("propose");
    expect(projectThreads(state()).map((r) => r.id)).toEqual([childId]);
    for (const id of ["other-project", "remote", "archived", "sibling"])
      expect(graph.sideChat?.(id)).toBeUndefined();
    await dispatch({
      kind: "chat.send",
      sessionId,
      cli: toolId,
      prompt: "Review these changes",
      idempotencyKey: "first",
    });
    expect(submissions()).toMatchObject([{ workspaceMode: "propose", threadStarts: [] }]);
    await dispatch({ kind: "session.select", sessionId: childId });
    await dispatch({ kind: "composer.setMode", mode: "propose" });
    expect(state().composerMode).toBe("read");
  });

  it("restores suggestions after clearing a project default without changing per-task choices", async () => {
    const env = await project(true);
    const { suggest, start, dispatch, viewKey, submissions } = env;
    const { writes } = preferenceServer(env);
    suggest("a");
    suggest("b");
    await changePreference(env, "other", "high");
    await dispatch({ kind: "project.threadOptions", viewKey, id: "b", model: "auto", effort: "" });
    await changePreference(env, "", "");
    expect(writes()).toMatchObject([
      { expectedRevision: "0", newThreads: { model: "other", effort: "high", toolId } },
      { expectedRevision: "1", newThreads: { toolId: "" } },
    ]);
    expect(submissions()).toHaveLength(0);
    await start("a", "b");
    expect(submissions()[0]?.threadStarts).toMatchObject([
      { proposalId: "a", model: "base", effort: "low" },
      { proposalId: "b", model: "auto", effort: "" },
    ]);
  });

  it("starts only the explicitly chosen tasks, separately from the draft and any mounted resources", async () => {
    const env = await project(true);
    const { state, requests, suggest, start, dispatch, viewKey, submissions } = env;
    preferenceServer(env);
    await dispatch({ kind: "composer.seedDraft", text: "Unsent main draft" });
    await dispatch({ kind: "composer.toggleSkill", name: "local" });
    suggest("one");
    suggest("two");
    await changePreference(env, "other", "high");
    expect(state().coordinationSettings?.newThreads).toMatchObject({
      toolId,
      model: "other",
      effort: "high",
    });
    await dispatch({
      kind: "project.threadOptions",
      viewKey,
      id: "one",
      model: "base",
      effort: "",
      note: "Only the parser",
    });
    expect(submissions()).toHaveLength(0);
    await Promise.all([start("one", "two"), start("one", "two")]);
    expect(submissions()).toHaveLength(1);
    expect(requests(ClefOp.SESSION_SEND)[0]?.idempotencyKey).toBeTruthy();
    expect(submissions()[0]).toMatchObject({
      sessionId,
      workspaceMode: "start_threads",
      toolId,
      expectedRevision: "head",
      allowPrediction: false,
      mountedSkills: [],
      attachments: [],
      threadStarts: [
        { proposalId: "one", model: "base", effort: "", note: "Only the parser" },
        { proposalId: "two", model: "other", effort: "high", note: "" },
      ],
    });
    expect(state().composerDraft).toBe("Unsent main draft");
    expect(state().composerMountedSkills).toEqual(["local"]);
    expect(state().selectedModel).toBe("base");
  });

  it("rejects invalid, incomplete, stale and mixed batches before sending", async () => {
    const { graph, state, suggest, start, dispatch, viewKey, submissions } = await project();
    suggest("pending", "");
    suggest("one");
    suggest("two", "later");
    suggest("expired", "first", { epoch: 1n });
    suggest("archived-child", "first", { childSessionId: "archived" });
    suggest("claimed", "first", { status: completed, childSessionId: childId });
    const rows = projectThreads(state());
    expect(rows.find((r) => r.id === "expired")?.status).toBe("unavailable");
    expect(rows.find((r) => r.id === "archived-child")?.status).toBe("unavailable");
    expect(rows.filter(readyToStart).map((r) => r.id)).toEqual(["one", "two"]);
    for (const ids of [
      [],
      ["pending"],
      ["missing"],
      ["one", "two"],
      ["one", "one"],
      ["claimed"],
      ["expired"],
      ["archived-child"],
    ])
      await start(...ids);
    await dispatch({ kind: "project.startThreads", viewKey: "other", ids: ["one"] });
    await dispatch({
      kind: "project.threadOptions",
      viewKey,
      id: "one",
      model: "gone",
      effort: "low",
    });
    await start("one");
    expect(submissions()).toHaveLength(0);
    expect(state().composerSending).toBe(false);
    expect(() =>
      parseExternalAppIntent({ kind: "project.startThreads", viewKey, ids: ["two"] })
    ).toThrow();
    expect(graph.getState().activeSessionId).toBe(sessionId);
  });

  it("returns the new answer after a read-only assignment without reusing the worker report", async () => {
    const { state, suggest, update, dispatch, viewKey, submissions, pane } = await project();
    const task = "review";
    const assignment = { childSessionId: childId, status: completed, childRunId: "original" };
    suggest(task, "request", assignment);
    update(
      SyncDeltaOp.SESSION_UPDATED,
      toBinary(
        SessionSchema,
        create(SessionSchema, {
          ...child,
          worktreeMode: "direct",
        })
      ),
      childId
    );
    update(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          id: childId,
          parentSessionId: sessionId,
          childSessionId: childId,
          runId: "original",
          status: completed,
          output: "Old result",
          role: child.title,
        })
      )
    );
    await pane(task);
    await dispatch({ kind: "composer.edit", viewKey, text: "Retain draft" });
    const answer = (turnId: string, content: string, eventSeq: bigint) =>
      update(
        SyncDeltaOp.ITEM_COMPLETED,
        toBinary(
          StreamBlockSchema,
          create(StreamBlockSchema, {
            id: turnId,
            sessionId: childId,
            content,
            role: PbStreamBlockRole.ASSISTANT,
            kind: PbStreamBlockKind.TEXT,
            meta: { turnId, eventSeq },
          })
        ),
        childId
      );
    answer("original", "Old result", 7n);
    const run = { sessionId: childId, runId: "follow-up", acceptedSeq: 8n };
    update(
      SyncDeltaOp.TURN_STARTED,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, {
          ...run,
          status: "running",
        })
      ),
      childId
    );
    update(
      SyncDeltaOp.TURN_COMPLETED,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, {
          ...run,
          status: "done",
        })
      ),
      childId
    );
    const rows = projectThreads(state());
    expect(rows.find((r) => r.id === task)?.status).toBe("continued");
    expect(currentAssignment(rows, task)).toMatchObject({ id: childId, status: "completed" });
    expect(currentAssignment(rows, task)?.activity).toBeUndefined();
    const stage = () => dispatch({ kind: "project.returnThread", id: childId, viewKey });
    await stage();
    expect(state().composerDraft).toBe("Retain draft");
    answer("follow-up", "Current answer", 9n);
    await stage();
    await stage();
    expect(state().composerDraft).toMatch(/^Retain draft\n\n.+Data path.+\nCurrent answer$/u);
    expect(submissions()).toHaveLength(0);
  });

  it("returns only a finished reply from the open child and appends once without submitting", async () => {
    const { suggest, state, pane, dispatch, update, viewKey, submissions, graph } = await project();
    const id = "one";
    const action = { kind: "project.returnThread", viewKey, id } as const;
    const run = { runId: "child-run", toolId, sessionId: childId, acceptedSeq: 8n };
    suggest(id, "first", { status: completed, childSessionId: childId });
    await pane(id);
    await dispatch({ kind: "composer.edit", viewKey, text: "My draft" });
    const childGraph = graph.sideChat?.(childId);
    if (!childGraph) throw new Error("Missing child");
    await childGraph.dispatcher.dispatch({
      kind: "composer.edit",
      viewKey: childGraph.getState().sessionViewKey,
      text: "Child draft",
    });
    update(
      SyncDeltaOp.TURN_STARTED,
      toBinary(TurnEventSchema, create(TurnEventSchema, { ...run, status: "running" })),
      childId
    );
    update(
      SyncDeltaOp.ITEM_COMPLETED,
      toBinary(
        StreamBlockSchema,
        create(StreamBlockSchema, {
          id: "child-block",
          sessionId: childId,
          role: PbStreamBlockRole.ASSISTANT,
          kind: PbStreamBlockKind.TEXT,
          content: "Verified result",
          meta: { turnId: run.runId, eventSeq: 9n },
        })
      ),
      childId
    );
    await dispatch(action);
    expect(state().composerDraft).toBe("My draft");
    update(
      SyncDeltaOp.TURN_COMPLETED,
      toBinary(TurnEventSchema, create(TurnEventSchema, { ...run, status: "done" })),
      childId
    );
    await dispatch(action);
    await dispatch(action);
    expect(state().composerDraft).toMatch(/^My draft\n\n.+Inspect one.+\nVerified result$/u);
    expect(childGraph.getState().composerDraft).toBe("Child draft");
    expect(submissions()).toHaveLength(0);
    await dispatch({ kind: "ui.toggleSummary", open: false });
    await childGraph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: childId,
      cli: toolId,
      prompt: "stale",
      idempotencyKey: "late",
    });
    expect(submissions()).toHaveLength(0);
  });

  it("keeps the chosen next model on reconnect and invalidates an unadvertised model", async () => {
    const { state, dispatch, update, submissions } = await project();
    await dispatch({ kind: "nav.setModel", model: "other" });
    await dispatch({ kind: "nav.setEffort", effort: "high" });
    await dispatch({ kind: "session.bootstrap" });
    expect(state()).toMatchObject({ selectedModel: "other", selectedEffort: "high" });
    update(
      SyncDeltaOp.SESSION_UPDATED,
      toBinary(
        SessionSchema,
        create(SessionSchema, { ...source, agentCapabilities: { models: ["base"] } })
      )
    );
    await dispatch({ kind: "composer.seedDraft", text: "Stay here" });
    await dispatch({
      kind: "chat.send",
      sessionId,
      cli: toolId,
      prompt: "Stay here",
      idempotencyKey: "missing",
    });
    expect(submissions()).toHaveLength(0);
    expect(state().composerDraft).toBe("Stay here");
  });

  it("captures the main and child model choices independently when starting tasks", async () => {
    const { dispatch, suggest, start, submissions } = await project();
    suggest("one");
    await dispatch({ kind: "nav.setModel", model: "other" });
    await dispatch({ kind: "nav.setEffort", effort: "high" });
    await start("one");
    expect(submissions()).toMatchObject([
      {
        toolId,
        model: "other",
        effort: "high",
        workspaceMode: "start_threads",
        threadStarts: [{ proposalId: "one", model: "base", effort: "low" }],
      },
    ]);
  });

  it("queues suggestions with the selected model and never steers, copies tools or transfers them", async () => {
    const { dispatch, requests, state, update, forks } = await project();
    const runId = "suggestion";
    const prompt = "Review the results";
    await dispatch({ kind: "composer.setMode", mode: "read" });
    await dispatch({ kind: "composer.toggleMcp", name: "docs" });
    await dispatch({ kind: "composer.toggleSkill", name: "review" });
    await dispatch({ kind: "composer.setMode", mode: "propose" });
    update(
      SyncDeltaOp.TURN_STARTED,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, {
          runId,
          toolId,
          sessionId,
          status: "running",
          model: "base",
          effort: "low",
          acceptedSeq: 8n,
        })
      )
    );
    const follow = { sessionId, prompt, fromComposer: true, expectedRunId: runId };
    await dispatch({ kind: "composer.seedDraft", text: prompt });
    await dispatch({ kind: "session.steer", ...follow, idempotencyKey: "steer" });
    await dispatch({
      kind: "session.queueUpsert",
      sessionId,
      prompt,
      fromComposer: true,
      mutation: "enqueue",
      itemId: "unbound",
    });
    expect(requests(ClefOp.SESSION_QUEUE_UPSERT)).toHaveLength(0);
    expect(state().composerDraft).toBe(prompt);
    await dispatch({ kind: "nav.setModel", model: "other" });
    await dispatch({ kind: "nav.setEffort", effort: "high" });
    await dispatch({
      kind: "session.queueUpsert",
      ...follow,
      mutation: "enqueue",
      itemId: "suggest",
    });
    const [queued] = requests(ClefOp.SESSION_QUEUE_UPSERT);
    if (!queued) throw new Error("Missing queued suggestion");
    const request = fromBinary(SessionQueueUpsertRequestSchema, queued.payload);
    expect(request).toMatchObject({
      model: "other",
      effort: "high",
      followUp: {
        toolId,
        runId,
        workspaceMode: "propose",
        mountedSkills: ["review"],
        mountedMcps: [],
      },
    });
    expect(state().composerDraft).toBe("");
    expect(state().sessions.find((s) => s.id === sessionId)?.latestRun?.model).toBe("base");
    const item = {
      id: "suggest",
      sessionId,
      prompt,
      model: "other",
      effort: "high",
      followUp: request.followUp,
    };
    update(
      SyncDeltaOp.QUEUE_UPDATED,
      toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, { sessionId, items: [item] })
      )
    );
    await dispatch({ kind: "composer.setMode", mode: "read" });
    expect(state().queuedBySession[sessionId]?.[0]).toMatchObject({
      toolId,
      workspaceMode: "propose",
      model: "other",
      effort: "high",
    });
    await dispatch({
      kind: "session.steer",
      sessionId,
      prompt,
      queueItemId: item.id,
      idempotencyKey: "steer-queued",
    });
    await dispatch({ kind: "sidechat.open", queueItemId: item.id });
    expect(requests(ClefOp.SESSION_STEER)).toHaveLength(0);
    expect(forks()).toHaveLength(0);
  });

  it("queues the next model while the current child keeps its run", async () => {
    const { state, dispatch, update, requests, graph, pane } = await project();
    await pane(childId);
    const target = graph.sideChat?.(childId);
    if (!target) throw new Error("Missing target");
    const runId = "existing";
    update(
      SyncDeltaOp.TURN_STARTED,
      toBinary(
        TurnEventSchema,
        create(TurnEventSchema, {
          runId,
          toolId,
          sessionId: childId,
          status: "running",
          model: "base",
          effort: "low",
          acceptedSeq: 8n,
        })
      ),
      childId
    );
    const send = target.dispatcher.dispatch;
    await send({ kind: "nav.setModel", model: "other" });
    await send({ kind: "nav.setEffort", effort: "high" });
    const follow = { sessionId: childId, fromComposer: true, prompt: "More", expectedRunId: runId };
    await send({ kind: "session.steer", ...follow, idempotencyKey: "steer" });
    expect(requests(ClefOp.SESSION_STEER)).toHaveLength(0);
    await send({
      kind: "session.queueUpsert",
      ...follow,
      mutation: "enqueue",
      itemId: "item",
      model: "other",
      effort: "high",
    });
    const queued = requests(ClefOp.SESSION_QUEUE_UPSERT).at(-1);
    expect(fromBinary(SessionQueueUpsertRequestSchema, queued!.payload)).toMatchObject({
      model: "other",
      effort: "high",
      sessionId: childId,
      followUp: { runId },
    });
    expect(state().sessions.find((s) => s.id === childId)?.latestRun?.model).toBe("base");
    expect(state().isStreaming).toBe(false);
    await dispatch({ kind: "ui.toggleSummary", open: false });
  });
});
