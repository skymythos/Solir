import { describe, expect, it, vi } from "vite-plus/test";
import {
  AuditReceiptSchema,
  AuditReceiptsListRequestSchema,
  AuditReceiptsListResponseSchema,
  BootstrapResponseSchema,
  ClefOp,
  create,
  DagDispatchRequestSchema,
  DagDispatchResponseSchema,
  DagGateCreateRequestSchema,
  DagGateResolveRequestSchema,
  DagGetRequestSchema,
  DagSnapshotSchema,
  DagTaskStatus,
  DecisionGateSchema,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  DeleteSessionRequestSchema,
  WorkspaceRemovalSchema,
  encodeProtoFrame,
  ForkSessionRequestSchema,
  FRAME_KIND,
  fromBinary,
  GuardianDecisionKind,
  GuardianOverrideRequestSchema,
  GuardianPolicySchema,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  PlanGoalStateSchema,
  PlanStepStatus,
  ProjectDiffResponseSchema,
  QueueMutationKind,
  ReplayCompletePayloadSchema,
  RiskLevel,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptRequestSchema,
  SendPromptResponseSchema,
  SessionQueueListRequestSchema,
  SessionQueueListResponseSchema,
  SessionQueueUpsertRequestSchema,
  SessionSchema,
  SessionSearchRequestSchema,
  SessionSearchResponseSchema,
  SessionSteerRequestSchema,
  SessionSteerResponseSchema,
  SetSessionPinnedRequestSchema,
  StreamBlockSchema,
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  TrustEntryKind,
  TrustEntryStatus,
  TrustLedgerEntrySchema,
  TrustLedgerListResponseSchema,
  TrustLedgerSetRequestSchema,
  type RpcRequest,
} from "@solir/protocol";
import { sessionHost } from "./testSupport/sessionHost";
import type { LinkModule } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent } from "./index";

type RpcResponder = (req: RpcRequest) => Uint8Array | null;

function createOrchestrationTestHarness(customHandler?: RpcResponder) {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  let queueItems: { id: string; sessionId: string; prompt: string; position: number }[] = [];

  const emitToClient = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
        reqId,
        ok: true,
        payload,
      })
    );
  };

  const emitSyncDelta = (
    op: SyncDeltaOp,
    payload: Uint8Array,
    opts?: { readonly topic?: SyncTopic; readonly sessionId?: string; readonly seq?: bigint }
  ) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: opts?.topic ?? SyncTopic.UNSPECIFIED,
        epoch: 1n,
        seq: opts?.seq ?? 0n,
        op,
        sessionId: opts?.sessionId ?? "",
        payload,
      })
    );
  };

  const emitReplayComplete = (topic: SyncTopic, lastSeq: bigint) => {
    const payload = toBinary(
      ReplayCompletePayloadSchema,
      create(ReplayCompletePayloadSchema, { topic, epoch: 1n, lastSeq, replayedCount: 0 })
    );
    emitSyncDelta(SyncDeltaOp.REPLAY_COMPLETE, payload, { topic, seq: lastSeq });
  };

  const mutateLocalQueue = (req: RpcRequest): Uint8Array => {
    const input = fromBinary(SessionQueueUpsertRequestSchema, req.payload);
    if (input.mutation === QueueMutationKind.ENQUEUE) {
      queueItems.push({
        id: `q-${queueItems.length + 1}`,
        sessionId: input.sessionId,
        prompt: input.prompt,
        position: queueItems.length,
      });
    } else if (input.mutation === QueueMutationKind.UPDATE) {
      queueItems = queueItems.map((item) => {
        if (item.id === input.itemId) return { ...item, prompt: input.prompt };
        return item;
      });
    } else if (input.mutation === QueueMutationKind.REORDER) {
      const byId = new Map(queueItems.map((item) => [item.id, item]));
      const ordered = input.orderedIds
        .map((id) => byId.get(id))
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      queueItems = ordered.map((item, idx) => ({ ...item, position: idx }));
    } else if (input.mutation === QueueMutationKind.REMOVE) {
      queueItems = queueItems
        .filter((item) => item.id !== input.itemId)
        .map((item, idx) => ({ ...item, position: idx }));
    } else if (input.mutation === QueueMutationKind.CLEAR) {
      queueItems = [];
    }
    return toBinary(
      SessionQueueListResponseSchema,
      create(SessionQueueListResponseSchema, {
        sessionId: input.sessionId,
        items: queueItems,
      })
    );
  };

  const defaultRpcHandlers: Readonly<Record<number, RpcResponder>> = {
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          sessions: [
            {
              id: "sess-main",
              title: "Main Session",
              projectId: "proj-1",
              toolId: "claude",
              worktreeMode: "direct",
              pinned: false,
            },
            {
              id: "sess-wt",
              title: "Worktree Thread",
              projectId: "proj-1",
              parentSessionId: "sess-main",
              toolId: "claude",
              worktreeMode: "worktree",
              worktreePath: "/tmp/wt/feat-stage-b",
              branch: "feat/stage-b",
              baseCommit: "abc1234",
              pinned: true,
            },
          ],
          projects: [
            {
              id: "proj-1",
              name: "Solir",
              dir: "/tmp/solir",
              branch: "main",
              coordinatorTool: "claude",
              isGitRepo: true,
              mainSessionId: "sess-main",
            },
          ],
        })
      ),
    [ClefOp.SESSION_SEND]: () =>
      toBinary(
        SendPromptResponseSchema,
        create(SendPromptResponseSchema, { runId: "run-1", userEventSeq: 3n })
      ),
    [ClefOp.SESSION_QUEUE_UPSERT]: mutateLocalQueue,
    [ClefOp.SESSION_QUEUE_LIST]: (req) => {
      const input = fromBinary(SessionQueueListRequestSchema, req.payload);
      return toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, {
          sessionId: input.sessionId,
          items: queueItems,
        })
      );
    },
    [ClefOp.SESSION_SET_PINNED]: (req) => {
      const input = fromBinary(SetSessionPinnedRequestSchema, req.payload);
      return toBinary(
        SessionSchema,
        create(SessionSchema, {
          id: input.sessionId,
          title: "Main Session",
          projectId: "proj-1",
          toolId: "claude",
          pinned: input.pinned,
        })
      );
    },
    [ClefOp.SESSION_FORK]: (req) => {
      const input = fromBinary(ForkSessionRequestSchema, req.payload);
      return toBinary(
        SessionSchema,
        create(SessionSchema, {
          id: "sess-fork-1",
          title: "Main Session (Fork)",
          projectId: "proj-1",
          parentSessionId: input.sessionId,
          toolId: "claude",
          worktreeMode: input.worktreeMode,
        })
      );
    },
    [ClefOp.SESSION_DELETE]: (req) => {
      const input = fromBinary(DeleteSessionRequestSchema, req.payload);
      return toBinary(
        WorkspaceRemovalSchema,
        create(WorkspaceRemovalSchema, { deletedSessionIds: [input.sessionId] })
      );
    },
    [ClefOp.SESSION_LOAD_BLOCKS]: () =>
      toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, { blocks: [], hasMore: false })
      ),
    [ClefOp.PROJECT_DIFF]: () =>
      toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_FILES]: () =>
      toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_THREADS]: () =>
      toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, { threads: [] })),
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        sentRequests.push(req);
        const customPayload = customHandler?.(req) ?? null;
        if (customPayload !== null) {
          replyOk(req.reqId, customPayload);
          continue;
        }
        const fallback = defaultRpcHandlers[req.op]?.(req) ?? null;
        if (fallback !== null) {
          replyOk(req.reqId, fallback);
        }
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };

  return {
    ...sessionHost(link),
    replyOk,
    sentRequests,
    emitSyncDelta,
    emitReplayComplete,
  };
}

function makeDagTestResponder(shouldRefuse: () => boolean): RpcResponder {
  const handlers: Readonly<Record<number, RpcResponder>> = {
    [ClefOp.ORCHESTRATION_DAG_GET]: (req) => {
      const input = fromBinary(DagGetRequestSchema, req.payload);
      return toBinary(
        DagSnapshotSchema,
        create(DagSnapshotSchema, {
          projectId: input.projectId,
          revision: 3n,
          tasks: [
            {
              id: "task-1",
              projectId: input.projectId,
              title: "Build protocol",
              status: DagTaskStatus.COMPLETED,
              baseCommit: "abc123",
              exitProof: {
                exitCode: 0,
                outputSha256: "aabb",
                finishedAtUnixMs: 1700000000000n,
                proven: true,
              },
            },
          ],
          gates: [
            {
              id: "gate-1",
              projectId: input.projectId,
              title: "Deploy approval",
              prompt: "Approve rollout?",
              resolved: false,
              approved: false,
            },
          ],
        })
      );
    },
    [ClefOp.ORCHESTRATION_DAG_DISPATCH]: (req) => {
      const input = fromBinary(DagDispatchRequestSchema, req.payload);
      if (shouldRefuse()) {
        return toBinary(
          DagDispatchResponseSchema,
          create(DagDispatchResponseSchema, {
            refused: true,
            refusalReason: "Worktree drifted from base commit",
          })
        );
      }
      return toBinary(
        DagDispatchResponseSchema,
        create(DagDispatchResponseSchema, {
          refused: false,
          task: {
            id: input.taskId || "task-2",
            projectId: input.projectId,
            title: input.title,
            prompt: input.prompt,
            toolId: input.toolId,
            dependsOn: input.dependsOn,
            gateId: input.gateId,
            useWorktree: input.useWorktree,
            status: DagTaskStatus.RUNNING,
          },
        })
      );
    },
    [ClefOp.ORCHESTRATION_GATE_CREATE]: (req) => {
      const input = fromBinary(DagGateCreateRequestSchema, req.payload);
      return toBinary(
        DecisionGateSchema,
        create(DecisionGateSchema, {
          id: input.gateId || "gate-created-1",
          projectId: input.projectId,
          title: input.title,
          prompt: input.prompt,
          resolved: false,
          approved: false,
        })
      );
    },
    [ClefOp.ORCHESTRATION_GATE_RESOLVE]: (req) => {
      const input = fromBinary(DagGateResolveRequestSchema, req.payload);
      return toBinary(
        DecisionGateSchema,
        create(DecisionGateSchema, {
          id: input.gateId,
          projectId: input.projectId,
          title: "Deploy approval",
          prompt: "Approve rollout?",
          resolved: true,
          approved: input.approved,
          resolvedBy: "local_host",
          resolvedAt: "2026-12-12T17:10:00Z",
        })
      );
    },
  };
  return (req) => handlers[req.op]?.(req) ?? null;
}

describe("Stage B Orchestration, Governance, Review & Attention", () => {
  it("validates L0 external orchestration intents and rejects malformed inputs", () => {
    expect(parseExternalAppIntent({ kind: "nav.setSettingsSection", section: "audit" })).toEqual({
      kind: "nav.setSettingsSection",
      section: "audit",
    });
    expect(
      parseExternalAppIntent({
        kind: "session.steer",
        sessionId: "s-1",
        prompt: "focus on tests",
      })
    ).toEqual({
      kind: "session.steer",
      sessionId: "s-1",
      prompt: "focus on tests",
      idempotencyKey: undefined,
    });
    expect(
      parseExternalAppIntent({
        kind: "session.queueUpsert",
        sessionId: "s-1",
        mutation: "reorder",
        orderedIds: ["q-2", "q-1"],
      })
    ).toEqual({
      kind: "session.queueUpsert",
      sessionId: "s-1",
      mutation: "reorder",
      itemId: undefined,
      prompt: undefined,
      model: undefined,
      effort: undefined,
      orderedIds: ["q-2", "q-1"],
    });
    expect(
      parseExternalAppIntent({
        kind: "governance.setTrustEntry",
        id: "t-1",
        entryKind: "lifecycle_hook",
        subjectPath: ".solir/hooks/pre.sh",
        contentSha256: "deadbeef",
        trusted: true,
        capabilities: ["exec"],
      })
    ).toEqual({
      kind: "governance.setTrustEntry",
      id: "t-1",
      entryKind: "lifecycle_hook",
      subjectPath: ".solir/hooks/pre.sh",
      contentSha256: "deadbeef",
      trusted: true,
      capabilities: ["exec"],
    });
    expect(parseExternalAppIntent({ kind: "governance.refreshTrustLedger" })).toEqual({
      kind: "governance.refreshTrustLedger",
    });
    expect(parseExternalAppIntent({ kind: "worktree.dismissRecoveryNotice" })).toEqual({
      kind: "worktree.dismissRecoveryNotice",
    });
    expect(parseExternalAppIntent({ kind: "attention.ackSession", sessionId: "s-2" })).toEqual({
      kind: "attention.ackSession",
      sessionId: "s-2",
    });

    expect(() =>
      parseExternalAppIntent({ kind: "session.queueUpsert", sessionId: "s-1", mutation: "bogus" })
    ).toThrow(/invalid field "mutation"/);
    expect(() =>
      parseExternalAppIntent({
        kind: "session.forkAtTurn",
        sessionId: "s-1",
        worktreeMode: "invalid",
      })
    ).toThrow(/invalid field "worktreeMode"/);
    expect(() =>
      parseExternalAppIntent({
        kind: "governance.setTrustEntry",
        id: "t-1",
        entryKind: "unknown",
        subjectPath: "a",
        contentSha256: "b",
        trusted: true,
      })
    ).toThrow(/invalid field "entryKind"/);
    expect(() =>
      parseExternalAppIntent({
        kind: "review.addDiffNote",
        projectId: "p-1",
        filePath: "a.ts",
        lineNumber: "42",
        lineText: "const x = 1",
        comment: "fix",
      })
    ).toThrow(/invalid field "lineNumber"/);
    expect(() =>
      parseExternalAppIntent({
        kind: "governance.setGuardianPolicy",
        enabled: "yes",
        allowLowRiskWorkspaceReads: false,
        allowLowRiskWorkspaceWrites: false,
      })
    ).toThrow(/invalid field "enabled"/);
  });

  it("drops invalid orchestration intents at L0 boundary before issuing Clef RPCs", async () => {
    const env = createOrchestrationTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "session.steer", sessionId: "s-1", prompt: "   " });
    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "s-1",
      mutation: "enqueue",
      prompt: "   ",
    });
    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "s-1",
      mutation: "update",
      prompt: "updated",
    });
    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "s-1",
      mutation: "reorder",
      orderedIds: ["   "],
    });
    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "s-1",
      mutation: "remove",
    });
    await graph.dispatcher.dispatch({
      kind: "session.forkAtTurn",
      sessionId: "s-1",
      upToSeq: -1,
    });
    await graph.dispatcher.dispatch({
      kind: "governance.refreshAudit",
      limit: 0,
    });
    expect(env.sentRequests).toHaveLength(0);

    await graph.dispatcher.dispatch({
      kind: "orchestration.dagDispatch",
      projectId: "proj-1",
      title: "   ",
      prompt: "do work",
    });
    expect(graph.getState().toastMessage).toBe("Task title and prompt are required");
    expect(env.sentRequests).toHaveLength(0);

    await graph.dispatcher.dispatch({
      kind: "governance.setTrustEntry",
      id: "t-1",
      entryKind: "workspace_setup",
      subjectPath: "Makefile",
      contentSha256: "   ",
      trusted: true,
    });
    expect(graph.getState().toastMessage).toBe("Trust entry fields are required");

    await graph.dispatcher.dispatch({
      kind: "review.addDiffNote",
      projectId: "proj-1",
      filePath: "src/app.ts",
      lineNumber: 0,
      lineText: "code",
      comment: "valid comment",
    });
    expect(graph.getState().toastMessage).toBe("Review note comment is required");
    expect(graph.getState().reviewNotesByProjectId["proj-1"]).toBeUndefined();

    graph.dispose();
  });

  it("sends the composer context only for a new bound steer", async () => {
    const env = createOrchestrationTestHarness((req) => {
      if (req.op !== ClefOp.SESSION_STEER) return null;
      return toBinary(
        SessionSteerResponseSchema,
        create(SessionSteerResponseSchema, { queuedInstead: true, queueItemId: "follow" })
      );
    });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "sess-main" });
    await dispatch({ kind: "composer.setMode", mode: "read" });
    await dispatch({ kind: "composer.toggleSkill", name: "review" });
    await dispatch({ kind: "composer.toggleMcp", name: "docs" });
    await dispatch({ kind: "composer.setCollaborationMode", mode: "plan" });
    const steer = {
      kind: "session.steer",
      sessionId: "sess-main",
      prompt: "Check this",
      expectedRunId: "run-1",
    } as const;
    await dispatch({ ...steer, idempotencyKey: "follow", fromComposer: true });
    await dispatch({ ...steer, idempotencyKey: "retry", queueItemId: "follow" });
    const requests = env.sentRequests
      .filter((req) => req.op === ClefOp.SESSION_STEER)
      .map((req) => fromBinary(SessionSteerRequestSchema, req.payload));
    expect(requests).toHaveLength(2);
    expect(requests[0]?.followUp).toMatchObject({
      runId: "run-1",
      mountedSkills: ["review"],
      mountedMcps: ["docs"],
      collaborationMode: "plan",
    });
    expect(requests[1]?.followUp).toBeUndefined();
    graph.dispose();
  });

  it("handles queue upsert, update, reorder, remove, clear, list, and steer -> queue sync delta", async () => {
    let steerMode: "deliver" | "queue" = "deliver";
    const env = createOrchestrationTestHarness((req) => {
      if (req.op !== ClefOp.SESSION_STEER) return null;
      const input = fromBinary(SessionSteerRequestSchema, req.payload);
      if (steerMode === "deliver") {
        return toBinary(
          SessionSteerResponseSchema,
          create(SessionSteerResponseSchema, { delivered: true, queuedInstead: false })
        );
      }
      const queuedSync = toBinary(
        SessionQueueListResponseSchema,
        create(SessionQueueListResponseSchema, {
          sessionId: input.sessionId,
          items: [
            {
              id: "q-steer-1",
              sessionId: input.sessionId,
              prompt: input.prompt,
              position: 0,
              createdAt: "2026-12-12T17:00:00Z",
            },
          ],
        })
      );
      env.emitSyncDelta(SyncDeltaOp.QUEUE_UPDATED, queuedSync, {
        topic: SyncTopic.ORCHESTRATION,
        sessionId: input.sessionId,
        seq: 1n,
      });
      return toBinary(
        SessionSteerResponseSchema,
        create(SessionSteerResponseSchema, {
          delivered: false,
          queuedInstead: true,
          queueItemId: "q-steer-1",
        })
      );
    });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "sess-main",
      mutation: "enqueue",
      prompt: "First follow-up",
    });
    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "sess-main",
      mutation: "enqueue",
      prompt: "Second follow-up",
    });
    expect(graph.getState().queuedBySession["sess-main"]?.map((q) => q.prompt)).toEqual([
      "First follow-up",
      "Second follow-up",
    ]);

    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "sess-main",
      mutation: "update",
      itemId: "q-1",
      prompt: "Edited first follow-up",
    });
    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "sess-main",
      mutation: "reorder",
      orderedIds: ["q-2", "q-1"],
    });
    expect(graph.getState().queuedBySession["sess-main"]?.map((q) => q.id)).toEqual(["q-2", "q-1"]);
    expect(graph.getState().queuedBySession["sess-main"]?.[1]?.prompt).toBe(
      "Edited first follow-up"
    );

    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "sess-main",
      mutation: "remove",
      itemId: "q-2",
    });
    expect(graph.getState().queuedBySession["sess-main"]?.map((q) => q.id)).toEqual(["q-1"]);

    await graph.dispatcher.dispatch({
      kind: "session.queueUpsert",
      sessionId: "sess-main",
      mutation: "clear",
    });
    await graph.dispatcher.dispatch({ kind: "session.queueList", sessionId: "sess-main" });
    expect(graph.getState().queuedBySession["sess-main"]).toEqual([]);

    await graph.dispatcher.dispatch({
      kind: "session.steer",
      sessionId: "sess-main",
      prompt: "Switch to unit tests",
      idempotencyKey: "steer-1",
    });
    expect(graph.getState().toastMessage).toBe("Steer sent to running turn");

    steerMode = "queue";
    await graph.dispatcher.dispatch({
      kind: "session.steer",
      sessionId: "sess-main",
      prompt: "Queue when idle",
      idempotencyKey: "steer-2",
    });
    expect(graph.getState().toastMessage).toBe("Queued follow-up message");
    expect(graph.getState().queuedBySession["sess-main"]).toHaveLength(1);
    expect(graph.getState().queuedBySession["sess-main"]?.[0]?.prompt).toBe("Queue when idle");

    graph.dispose();
  });

  it("handles session pinning, turn-level fork, subagent updates, and plan goal sync deltas", async () => {
    const env = createOrchestrationTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    env.emitReplayComplete(SyncTopic.ORCHESTRATION, 0n);

    expect(graph.getState().sessions.find((s) => s.id === "sess-wt")?.pinned).toBe(true);
    expect(graph.getState().sessions.find((s) => s.id === "sess-main")?.pinned).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "session.setPinned",
      sessionId: "sess-main",
      pinned: true,
    });
    expect(graph.getState().sessions.find((s) => s.id === "sess-main")?.pinned).toBe(true);
    expect(graph.getState().toastMessage).toBe("Session pinned");

    await graph.dispatcher.dispatch({
      kind: "session.forkAtTurn",
      sessionId: "sess-main",
      upToSeq: 7,
      worktreeMode: "new_worktree",
    });
    const forkReq = env.sentRequests.find((r) => r.op === ClefOp.SESSION_FORK);
    expect(forkReq).toBeDefined();
    const decodedFork = fromBinary(ForkSessionRequestSchema, forkReq!.payload);
    expect(decodedFork.upToSeq).toBe(7n);
    expect(decodedFork.worktreeMode).toBe("new_worktree");
    expect(graph.getState().activeSessionId).toBe("sess-fork-1");

    const subRunning = toBinary(
      SubagentActivitySchema,
      create(SubagentActivitySchema, {
        id: "sub-1",
        parentSessionId: "sess-main",
        childSessionId: "sess-child-1",
        role: "Verifier",
        toolId: "codex",
        model: "gpt-5",
        status: SubagentStatus.RUNNING,
        summary: "Running tests",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.SUBAGENT_UPDATED, subRunning, {
      topic: SyncTopic.ORCHESTRATION,
      sessionId: "sess-main",
      seq: 1n,
    });
    const subDone = toBinary(
      SubagentActivitySchema,
      create(SubagentActivitySchema, {
        id: "sub-1",
        parentSessionId: "sess-main",
        childSessionId: "sess-child-1",
        role: "Verifier",
        toolId: "codex",
        model: "gpt-5",
        status: SubagentStatus.COMPLETED,
        summary: "All tests green",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.SUBAGENT_UPDATED, subDone, {
      topic: SyncTopic.ORCHESTRATION,
      sessionId: "sess-main",
      seq: 2n,
    });
    expect(graph.getState().subagentsBySession["sess-main"]).toHaveLength(1);
    expect(graph.getState().subagentsBySession["sess-main"]?.[0]?.status).toBe("completed");

    const planBytes = toBinary(
      PlanGoalStateSchema,
      create(PlanGoalStateSchema, {
        sessionId: "sess-main",
        objective: "Ship Stage B",
        steps: [
          { id: "st-1", title: "Wire mappers", status: PlanStepStatus.COMPLETED },
          { id: "st-2", title: "Run tests", status: PlanStepStatus.IN_PROGRESS },
        ],
      })
    );
    env.emitSyncDelta(SyncDeltaOp.PLAN_UPDATED, planBytes, {
      topic: SyncTopic.ORCHESTRATION,
      sessionId: "sess-main",
      seq: 3n,
    });
    expect(graph.getState().planGoalBySession["sess-main"]?.objective).toBe("Ship Stage B");
    expect(graph.getState().planGoalBySession["sess-main"]?.steps[1]?.status).toBe("in_progress");

    graph.dispose();
  });

  it("handles DAG refresh, dispatch, refusal, gate resolution, and DAG sync deltas", async () => {
    let refuseNextDispatch = false;
    const env = createOrchestrationTestHarness(makeDagTestResponder(() => refuseNextDispatch));
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "orchestration.dagRefresh", projectId: "proj-1" });
    const initialDag = graph.getState().dagByProjectId["proj-1"]!;
    expect(initialDag.revision).toBe(3);
    expect(initialDag.tasks[0]!.exitProof!.proven).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "orchestration.dagDispatch",
      projectId: "proj-1",
      taskId: "task-2",
      title: "Run integration suite",
      prompt: "Execute full suite",
      dependsOn: ["task-1"],
      gateId: "gate-1",
    });
    const dispatchedDag = graph.getState().dagByProjectId["proj-1"]!;
    expect(dispatchedDag.tasks).toHaveLength(2);
    expect(dispatchedDag.tasks[1]!.status).toBe("running");

    refuseNextDispatch = true;
    await graph.dispatcher.dispatch({
      kind: "orchestration.dagDispatch",
      projectId: "proj-1",
      title: "Stale task",
      prompt: "Should refuse",
    });
    expect(graph.getState().toastMessage).toBe("Worktree drifted from base commit");

    await graph.dispatcher.dispatch({
      kind: "orchestration.gateResolve",
      projectId: "proj-1",
      gateId: "gate-1",
      approved: true,
      comment: "Ship it",
    });
    const resolvedGate = graph.getState().dagByProjectId["proj-1"]!.gates[0]!;
    expect(resolvedGate.resolved).toBe(true);
    expect(resolvedGate.approved).toBe(true);

    const syncedSnap = toBinary(
      DagSnapshotSchema,
      create(DagSnapshotSchema, {
        projectId: "proj-1",
        revision: 9n,
        tasks: [
          {
            id: "task-2",
            projectId: "proj-1",
            title: "Run integration suite",
            status: DagTaskStatus.COMPLETED,
          },
        ],
      })
    );
    env.emitSyncDelta(SyncDeltaOp.DAG_UPDATED, syncedSnap);
    const syncedDag = graph.getState().dagByProjectId["proj-1"]!;
    expect(syncedDag.revision).toBe(9);
    expect(syncedDag.tasks[0]!.status).toBe("completed");

    graph.dispose();
  });

  it("limits permission updates to a supported conversation", () => {
    const intent = {
      kind: "governance.setAgentPermission",
      toolId: "claude",
      mode: "auto",
      confirmFull: false,
      revision: 1,
    };
    expect(() => parseExternalAppIntent(intent)).toThrow(/sessionId/);
    expect(() => parseExternalAppIntent({ ...intent, sessionId: " " })).toThrow(/sessionId/);
    expect(() =>
      parseExternalAppIntent({ ...intent, sessionId: "sess-main", toolId: "unsupported" })
    ).toThrow(/toolId/);
  });

  it("blocks sending a stale grant while a downgrade is pending across session changes", async () => {
    const env = createOrchestrationTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    const dispatch = graph.dispatcher.dispatch;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "sess-main" });
    const change = dispatch({
      kind: "governance.setAgentPermission",
      toolId: "claude",
      sessionId: "sess-main",
      mode: "ask",
      confirmFull: false,
      revision: 0,
    });
    await vi.waitFor(() => expect(graph.getState().composerSending).toBe(true));
    const request = env.sentRequests.find((r) => r.op === ClefOp.GUARDIAN_SET_POLICY);
    expect(request).toBeDefined();
    await dispatch({ kind: "session.select", sessionId: "sess-wt" });
    expect(graph.getState().composerSending).toBe(false);
    await dispatch({ kind: "session.select", sessionId: "sess-main" });
    expect(graph.getState().composerSending).toBe(true);
    await dispatch({
      kind: "chat.send",
      sessionId: "sess-main",
      cli: "claude",
      prompt: "check",
      idempotencyKey: "stale-grant",
    });
    expect(env.sentRequests.some((r) => r.op === ClefOp.SESSION_SEND)).toBe(false);
    env.replyOk(
      request!.reqId,
      toBinary(
        GuardianPolicySchema,
        create(GuardianPolicySchema, { revision: 1, agentModes: { "claude:sess-main": "ask" } })
      )
    );
    await change;
    expect(graph.getState().composerSending).toBe(false);
    expect(graph.getState().guardianPolicy.agentModes?.["claude:sess-main"]).toBe("ask");
    graph.dispose();
  });

  it("only resumes a read-only project turn after the scoped permission is saved", async () => {
    const env = createOrchestrationTestHarness((req) => {
      if (req.op !== ClefOp.GUARDIAN_SET_POLICY) return null;
      const { change } = fromBinary(GuardianPolicySchema, req.payload);
      return toBinary(
        GuardianPolicySchema,
        create(GuardianPolicySchema, {
          revision: (change?.revision ?? 0) + 1,
          agentModes: { "claude:sess-main": "auto" },
        })
      );
    });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-main" });
    await graph.dispatcher.dispatch({ kind: "composer.setMode", mode: "read" });
    expect(graph.getState().composerMode).toBe("read");
    const intent = {
      kind: "governance.setAgentPermission",
      toolId: "claude",
      sessionId: "sess-main",
      mode: "auto",
      confirmFull: false,
      revision: 0,
    } as const;
    await graph.dispatcher.dispatch({ ...intent, sessionId: "sess-wt" });
    expect(env.sentRequests.filter((r) => r.op === ClefOp.GUARDIAN_SET_POLICY)).toHaveLength(0);
    await graph.dispatcher.dispatch({ ...intent, mode: "full", confirmFull: true });
    expect(graph.getState().composerMode).toBe("read");
    await graph.dispatcher.dispatch({ ...intent, revision: 1 });
    expect(graph.getState().composerMode).toBe("workspace");
    const requests = env.sentRequests.filter((r) => r.op === ClefOp.GUARDIAN_SET_POLICY);
    expect(requests).toHaveLength(2);
    expect(fromBinary(GuardianPolicySchema, requests[1]!.payload).change).toMatchObject({
      toolId: "claude",
      sessionId: "sess-main",
      mode: "auto",
      confirmFull: false,
      revision: 1,
    });
    graph.dispose();
  });

  it("handles trust ledger, guardian policy, audit receipts, human override, and 200-item audit cap", async () => {
    const env = createOrchestrationTestHarness((req) => {
      if (req.op === ClefOp.TRUST_LEDGER_LIST) {
        return toBinary(
          TrustLedgerListResponseSchema,
          create(TrustLedgerListResponseSchema, {
            entries: [
              {
                id: "trust-1",
                kind: TrustEntryKind.WORKSPACE_SETUP,
                subjectPath: ".solir/setup.sh",
                contentSha256: "hash-a",
                trustedSha256: "",
                status: TrustEntryStatus.UNTRUSTED,
                capabilities: ["shell"],
              },
            ],
          })
        );
      }
      if (req.op === ClefOp.TRUST_LEDGER_SET) {
        const input = fromBinary(TrustLedgerSetRequestSchema, req.payload);
        let status = TrustEntryStatus.REVOKED;
        let trustedSha256 = "";
        if (input.trusted) {
          status = TrustEntryStatus.TRUSTED;
          trustedSha256 = input.contentSha256;
        }
        return toBinary(
          TrustLedgerEntrySchema,
          create(TrustLedgerEntrySchema, {
            id: input.id,
            kind: input.kind,
            subjectPath: input.subjectPath,
            contentSha256: input.contentSha256,
            trustedSha256,
            status,
            capabilities: input.capabilities,
          })
        );
      }
      if (req.op === ClefOp.AUDIT_RECEIPTS_LIST) {
        const input = fromBinary(AuditReceiptsListRequestSchema, req.payload);
        expect(input.limit).toBe(25);
        return toBinary(
          AuditReceiptsListResponseSchema,
          create(AuditReceiptsListResponseSchema, {
            receipts: [
              {
                receiptId: "rcpt-1",
                sessionId: "sess-main",
                projectId: "proj-1",
                actionKind: "pty_write_stdin",
                targetResource: "/tmp/solir",
                riskLevel: RiskLevel.HIGH,
                decision: GuardianDecisionKind.LOW_RISK_ALLOW,
                reviewer: "guardian",
                rationale: "Read-only command",
                serverStampHex: "ff00aa",
              },
            ],
            guardianPolicy: {
              enabled: true,
              allowLowRiskWorkspaceReads: true,
              allowLowRiskWorkspaceWrites: false,
            },
          })
        );
      }
      if (req.op === ClefOp.GUARDIAN_SET_POLICY) {
        const input = fromBinary(GuardianPolicySchema, req.payload);
        return toBinary(GuardianPolicySchema, create(GuardianPolicySchema, input));
      }
      if (req.op === ClefOp.GUARDIAN_OVERRIDE) {
        const input = fromBinary(GuardianOverrideRequestSchema, req.payload);
        return toBinary(
          AuditReceiptSchema,
          create(AuditReceiptSchema, {
            receiptId: `override-${input.receiptId}`,
            sessionId: "sess-main",
            projectId: "proj-1",
            actionKind: "human_override",
            targetResource: input.receiptId,
            riskLevel: RiskLevel.CRITICAL,
            decision: GuardianDecisionKind.ESCALATE_HUMAN,
            reviewer: "human",
            rationale: input.comment,
            serverStampHex: "cc11dd",
          })
        );
      }
      return null;
    });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "governance.refreshTrustLedger" });
    expect(graph.getState().trustLedger).toHaveLength(1);
    expect(graph.getState().trustLedger[0]?.status).toBe("untrusted");

    await graph.dispatcher.dispatch({
      kind: "governance.setTrustEntry",
      id: "trust-1",
      entryKind: "workspace_setup",
      subjectPath: ".solir/setup.sh",
      contentSha256: "hash-a",
      trusted: true,
      capabilities: ["shell"],
    });
    expect(graph.getState().trustLedger[0]?.status).toBe("trusted");
    expect(graph.getState().toastMessage).toBe("Trust entry approved");

    await graph.dispatcher.dispatch({
      kind: "governance.refreshAudit",
      limit: 25,
      sessionId: "sess-main",
    });
    expect(graph.getState().guardianPolicy.enabled).toBe(true);
    expect(graph.getState().guardianPolicy.allowLowRiskWorkspaceReads).toBe(true);
    expect(graph.getState().auditReceipts[0]?.decision).toBe("low_risk_allow");

    await graph.dispatcher.dispatch({
      kind: "governance.setGuardianPolicy",
      enabled: true,
      allowLowRiskWorkspaceReads: true,
      allowLowRiskWorkspaceWrites: true,
    });
    expect(graph.getState().guardianPolicy.allowLowRiskWorkspaceWrites).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "governance.overrideReceipt",
      receiptId: "rcpt-1",
      comment: "Verified safe by owner",
    });
    expect(graph.getState().auditReceipts[0]?.receiptId).toBe("override-rcpt-1");
    expect(graph.getState().auditReceipts[0]?.riskLevel).toBe("critical");

    for (let i = 0; i < 205; i += 1) {
      const payload = toBinary(
        AuditReceiptSchema,
        create(AuditReceiptSchema, {
          receiptId: `rcpt-sync-${i}`,
          sessionId: "sess-main",
          riskLevel: RiskLevel.HIGH,
          decision: GuardianDecisionKind.DENY,
        })
      );
      env.emitSyncDelta(SyncDeltaOp.AUDIT_RECORDED, payload);
    }
    expect(graph.getState().auditReceipts).toHaveLength(200);
    expect(graph.getState().auditReceipts[0]?.receiptId).toBe("rcpt-sync-204");

    const dupPayload = toBinary(
      AuditReceiptSchema,
      create(AuditReceiptSchema, {
        receiptId: "rcpt-sync-200",
        sessionId: "sess-main",
        riskLevel: RiskLevel.CRITICAL,
        decision: GuardianDecisionKind.ESCALATE_HUMAN,
      })
    );
    env.emitSyncDelta(SyncDeltaOp.AUDIT_RECORDED, dupPayload);
    expect(graph.getState().auditReceipts).toHaveLength(200);
    expect(graph.getState().auditReceipts[0]?.receiptId).toBe("rcpt-sync-200");
    expect(graph.getState().auditReceipts[0]?.riskLevel).toBe("critical");

    graph.dispose();
  });

  it("batches and delivers inline diff review notes via chat.send when idle and session.steer when streaming", async () => {
    const env = createOrchestrationTestHarness((req) => {
      if (req.op === ClefOp.SESSION_STEER) {
        return toBinary(
          SessionSteerResponseSchema,
          create(SessionSteerResponseSchema, { delivered: true, queuedInstead: false })
        );
      }
      return null;
    });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({
      kind: "review.deliverNotes",
      projectId: "proj-1",
      sessionId: "sess-main",
    });
    expect(graph.getState().toastMessage).toBe("No review notes queued");

    await graph.dispatcher.dispatch({
      kind: "review.addDiffNote",
      projectId: "proj-1",
      filePath: "packages/stave/src/app.ts",
      lineNumber: 42,
      lineText: "const count = 0;",
      comment: "Use immutable initial value",
    });
    await graph.dispatcher.dispatch({
      kind: "review.addDiffNote",
      projectId: "proj-1",
      filePath: "packages/stave/src/util.ts",
      lineNumber: null,
      lineText: "",
      comment: "Add missing guard clause",
    });
    const notes = graph.getState().reviewNotesByProjectId["proj-1"] ?? [];
    expect(notes).toHaveLength(2);

    await graph.dispatcher.dispatch({
      kind: "review.removeDiffNote",
      projectId: "proj-1",
      noteId: notes[1]!.id,
    });
    expect(graph.getState().reviewNotesByProjectId["proj-1"]).toHaveLength(1);

    await graph.dispatcher.dispatch({
      kind: "review.deliverNotes",
      projectId: "proj-1",
      sessionId: "sess-main",
      summaryPrompt: "Apply these diff fixes:",
    });
    const sendReq = env.sentRequests.find((r) => r.op === ClefOp.SESSION_SEND);
    expect(sendReq).toBeDefined();
    const sentPrompt = fromBinary(SendPromptRequestSchema, sendReq!.payload).prompt;
    expect(sentPrompt).toContain("Apply these diff fixes:");
    expect(sentPrompt).toContain("packages/stave/src/app.ts:42");
    expect(sentPrompt).toContain("Use immutable initial value");
    expect(graph.getState().reviewNotesByProjectId["proj-1"]).toEqual([]);
    expect(graph.getState().toastMessage).toBe("Delivered 1 review note");

    await graph.dispatcher.dispatch({
      kind: "review.addDiffNote",
      projectId: "proj-1",
      filePath: "packages/stave/src/stream.ts",
      lineNumber: 10,
      lineText: "return next;",
      comment: "Handle empty stream",
    });
    await graph.dispatcher.dispatch({
      kind: "review.deliverNotes",
      projectId: "proj-1",
      sessionId: "sess-main",
    });
    const steerReq = env.sentRequests.find((r) => r.op === ClefOp.SESSION_STEER);
    expect(steerReq).toBeDefined();
    const steeredPrompt = fromBinary(SessionSteerRequestSchema, steerReq!.payload).prompt;
    expect(steeredPrompt).toContain("packages/stave/src/stream.ts:10");
    expect(graph.getState().reviewNotesByProjectId["proj-1"]).toEqual([]);

    await graph.dispatcher.dispatch({
      kind: "review.addDiffNote",
      projectId: "proj-1",
      filePath: "a.ts",
      lineText: "x",
      comment: "temp",
    });
    await graph.dispatcher.dispatch({ kind: "review.clearDiffNotes", projectId: "proj-1" });
    expect(graph.getState().reviewNotesByProjectId["proj-1"]).toEqual([]);

    graph.dispose();
  });

  it("coalesces completed edits in the active thread without refreshing on proposals or failures", async () => {
    const env = createOrchestrationTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-1" });
    const count = () => env.sentRequests.filter((r) => r.op === ClefOp.PROJECT_DIFF).length;
    const before = count();
    let seq = 0n;
    function send(sessionId: string, toolStatus: string) {
      seq += 1n;
      const payload = toBinary(
        StreamBlockSchema,
        create(StreamBlockSchema, {
          id: "change-" + String(seq),
          sessionId,
          role: PbStreamBlockRole.ASSISTANT,
          kind: PbStreamBlockKind.DIFF,
          content: "+ok",
          meta: { filePath: "file.ts", toolStatus },
        })
      );
      env.emitSyncDelta(SyncDeltaOp.ITEM_COMPLETED, payload, { sessionId, seq });
    }
    vi.useFakeTimers();
    try {
      send("sess-wt", "completed");
      send("sess-main", "proposed");
      send("sess-main", "failed");
      await vi.advanceTimersByTimeAsync(500);
      expect(count()).toBe(before);
      send("sess-main", "completed");
      send("sess-main", "completed");
      await vi.advanceTimersByTimeAsync(500);
      expect(count()).toBe(before + 1);
    } finally {
      graph.dispose();
      vi.useRealTimers();
    }
  });

  it("handles attention auto-ack, worktree recovery notices on merge/delete, and audit settings section", async () => {
    const env = createOrchestrationTestHarness();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "nav.setSettingsSection", section: "audit" });
    expect(graph.getState().settingsSection).toBe("audit");
    expect(graph.getState().activeTab).toBe("settings");

    const bgBlock = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-bg-1",
        sessionId: "sess-wt",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        content: "Background update",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.ITEM_STARTED, bgBlock, { sessionId: "sess-wt" });
    expect(graph.getState().unreadBySession["sess-wt"]).toBe(1);

    await graph.dispatcher.dispatch({ kind: "attention.ackSession", sessionId: "sess-wt" });
    expect(graph.getState().unreadBySession["sess-wt"]).toBeUndefined();

    const bgBlock2 = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-bg-2",
        sessionId: "sess-wt",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        content: "Second background update",
      })
    );
    env.emitSyncDelta(SyncDeltaOp.ITEM_STARTED, bgBlock2, { sessionId: "sess-wt" });
    expect(graph.getState().unreadBySession["sess-wt"]).toBe(1);
    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-wt" });
    expect(graph.getState().unreadBySession["sess-wt"]).toBeUndefined();

    await graph.dispatcher.dispatch({ kind: "session.delete", sessionId: "sess-wt" });
    expect(graph.getState().worktreeRecoveryNotice?.sessionId).toBe("sess-wt");
    expect(graph.getState().worktreeRecoveryNotice?.branch).toBe("feat/stage-b");
    expect(graph.getState().worktreeRecoveryNotice?.baseCommit).toBe("abc1234");

    expect(graph.getState().worktreeRecoveryNotice?.title).toBe("Worktree Thread");
    await graph.dispatcher.dispatch({ kind: "worktree.dismissRecoveryNotice" });
    expect(graph.getState().worktreeRecoveryNotice).toBeNull();

    graph.dispose();
  });

  it("handles decision gate creation, DAG useWorktree propagation, and session search plumbing", async () => {
    const env = createOrchestrationTestHarness((req) => {
      if (req.op === ClefOp.SESSION_SEARCH) {
        const input = fromBinary(SessionSearchRequestSchema, req.payload);
        return toBinary(
          SessionSearchResponseSchema,
          create(SessionSearchResponseSchema, {
            hits: [
              {
                sessionId: "sess-wt",
                title: "Worktree Thread",
                cli: "claude",
                snippet: `matched ${input.query}`,
                updatedAtUnix: 1797094800n,
              },
            ],
          })
        );
      }
      return makeDagTestResponder(() => false)(req);
    });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });

    expect(
      parseExternalAppIntent({
        kind: "orchestration.gateCreate",
        projectId: "proj-1",
        title: "Security Signoff",
        prompt: "Review diff",
      })
    ).toEqual({
      kind: "orchestration.gateCreate",
      projectId: "proj-1",
      gateId: undefined,
      title: "Security Signoff",
      prompt: "Review diff",
    });

    expect(parseExternalAppIntent({ kind: "session.search", query: "auth", limit: 10 })).toEqual({
      kind: "session.search",
      query: "auth",
      limit: 10,
    });

    await graph.dispatcher.dispatch({
      kind: "orchestration.gateCreate",
      projectId: "proj-1",
      title: "   ",
    });
    expect(graph.getState().toastMessage).toBe("Gate title is required");
    expect(env.sentRequests).toHaveLength(0);

    await graph.dispatcher.dispatch({
      kind: "orchestration.gateCreate",
      projectId: "proj-1",
      title: "Security Signoff",
      prompt: "Confirm sandbox policy",
    });
    const createdGate = graph.getState().dagByProjectId["proj-1"]?.gates[0];
    expect(createdGate?.id).toBe("gate-created-1");
    expect(createdGate?.title).toBe("Security Signoff");

    await graph.dispatcher.dispatch({
      kind: "orchestration.dagDispatch",
      projectId: "proj-1",
      title: "Direct task",
      prompt: "Run checks",
      gateId: "gate-created-1",
      useWorktree: false,
    });
    const dispatchReq = env.sentRequests.find((r) => r.op === ClefOp.ORCHESTRATION_DAG_DISPATCH);
    expect(dispatchReq).toBeDefined();
    const decodedDispatch = fromBinary(DagDispatchRequestSchema, dispatchReq!.payload);
    expect(decodedDispatch.useWorktree).toBe(false);
    expect(graph.getState().dagByProjectId["proj-1"]?.tasks[0]?.prompt).toBe("Run checks");
    expect(graph.getState().dagByProjectId["proj-1"]?.tasks[0]?.useWorktree).toBe(false);

    await graph.dispatcher.dispatch({ kind: "session.search", query: "sandbox", limit: 5 });
    expect(graph.getState().sessionSearchQuery).toBe("sandbox");
    expect(graph.getState().sessionSearchBusy).toBe(false);
    expect(graph.getState().sessionSearchHits).toEqual([
      {
        sessionId: "sess-wt",
        title: "Worktree Thread",
        cli: "claude",
        snippet: "matched sandbox",
        updatedAtUnix: 1797094800,
      },
    ]);

    const searchCountBeforeClear = env.sentRequests.filter(
      (r) => r.op === ClefOp.SESSION_SEARCH
    ).length;
    await graph.dispatcher.dispatch({ kind: "session.search", query: "   " });
    expect(graph.getState().sessionSearchQuery).toBe("");
    expect(graph.getState().sessionSearchHits).toEqual([]);
    expect(env.sentRequests.filter((r) => r.op === ClefOp.SESSION_SEARCH)).toHaveLength(
      searchCountBeforeClear
    );

    graph.dispose();
  });
});
