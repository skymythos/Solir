import { describe, expect, it } from "vitest";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  CreateSessionRequestSchema,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListProjectArtifactsResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  MergeSessionRequestSchema,
  MergeSessionResponseSchema,
  ProjectDiffResponseSchema,
  ProjectMemoryResponseSchema,
  ProjectSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import { createObjectGraph } from "./index";

function buildSessionPayload(payload: Uint8Array) {
  const r = fromBinary(CreateSessionRequestSchema, payload);
  const isThread = Boolean(r.projectId && r.useWorktree);
  if (isThread) {
    return toBinary(
      SessionSchema,
      create(SessionSchema, {
        id: "sess-thread-1",
        title: r.title,
        projectId: r.projectId,
        parentSessionId: r.parentSessionId,
        worktreeMode: "worktree",
        worktreePath: "/tmp/wt/thread-1",
        branch: "solir/thread-1",
        toolId: r.toolId || "claude",
      })
    );
  }
  return toBinary(
    SessionSchema,
    create(SessionSchema, {
      id: "sess-quick-2",
      title: r.title,
      projectId: r.projectId,
      parentSessionId: r.parentSessionId,
      toolId: r.toolId || "claude",
    })
  );
}

function buildMergePayload(
  payload: Uint8Array,
  conflictMerge: boolean,
  mergeRequests: Array<{ sessionId: string; cleanupWorktree: boolean }>
) {
  const r = fromBinary(MergeSessionRequestSchema, payload);
  mergeRequests.push({ sessionId: r.sessionId, cleanupWorktree: r.cleanupWorktree });
  if (conflictMerge) {
    return toBinary(
      MergeSessionResponseSchema,
      create(MergeSessionResponseSchema, {
        sessionId: r.sessionId,
        merged: false,
        targetBranch: "main",
        detail: "Merge conflict detected",
        conflictFiles: ["src/index.ts"],
      })
    );
  }
  return toBinary(
    MergeSessionResponseSchema,
    create(MergeSessionResponseSchema, {
      sessionId: r.sessionId,
      merged: true,
      targetBranch: "main",
      detail: "Merged into main",
      conflictFiles: [],
    })
  );
}

function createProjectThreadsTestEnv(opts: { conflictMerge?: boolean } = {}) {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const storage = new Map<string, string>();
  const mergeRequests: Array<{ sessionId: string; cleanupWorktree: boolean }> = [];
  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };
  const replyOk = (reqId: string, payload: Uint8Array) =>
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));

  const handleProjectOp = (reqId: string, op: number) => {
    if (op === ClefOp.PROJECT_CREATE) {
      replyOk(
        reqId,
        toBinary(
          ProjectSchema,
          create(ProjectSchema, {
            id: "proj-1",
            name: "Alpha",
            dir: "/tmp/alpha",
            branch: "main",
            coordinatorTool: "claude",
            isGitRepo: true,
            mainSessionId: "sess-main-1",
          })
        )
      );
      return;
    }
    if (op === ClefOp.PROJECT_DIFF) {
      replyOk(
        reqId,
        toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: "proj-1",
            files: [{ path: "feat.ts", added: 5, deleted: 1, patch: "+x" }],
          })
        )
      );
      return;
    }
    if (op === ClefOp.PROJECT_LIST_FILES) {
      replyOk(reqId, toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, {})));
      return;
    }
    if (op === ClefOp.PROJECT_LIST_THREADS) {
      replyOk(reqId, toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, {})));
      return;
    }
    if (op === ClefOp.PROJECT_MEMORY_GET) {
      replyOk(
        reqId,
        toBinary(ProjectMemoryResponseSchema, create(ProjectMemoryResponseSchema, {}))
      );
      return;
    }
    if (op === ClefOp.PROJECT_ARTIFACTS_LIST) {
      replyOk(
        reqId,
        toBinary(ListProjectArtifactsResponseSchema, create(ListProjectArtifactsResponseSchema, {}))
      );
    }
  };

  const handleSessionOp = (reqId: string, op: number, payload: Uint8Array) => {
    if (op === ClefOp.SESSION_BOOTSTRAP) {
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            sessions: [{ id: "sess-quick", title: "Quick Chat", toolId: "claude" }],
          })
        )
      );
      return;
    }
    if (op === ClefOp.SESSION_CREATE) {
      replyOk(reqId, buildSessionPayload(payload));
      return;
    }
    if (op === ClefOp.SESSION_LOAD_BLOCKS) {
      const r = fromBinary(LoadSessionBlocksRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: r.sessionId,
            blocks: [],
            latestSeq: 0n,
            hasMore: false,
          })
        )
      );
      return;
    }
    if (op === ClefOp.SESSION_MERGE) {
      replyOk(reqId, buildMergePayload(payload, Boolean(opts.conflictMerge), mergeRequests));
    }
  };

  const replyReplayComplete = (helloPayload: Uint8Array) => {
    const hello = decodeProtoFrame(SyncHelloSchema, {
      kind: FRAME_KIND.SYNC_HELLO,
      payload: helloPayload,
    });
    for (const c of hello.cursors) {
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: c.topic,
          epoch: c.epoch,
          seq: c.lastSeq,
          op: SyncDeltaOp.REPLAY_COMPLETE,
          payload: toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: c.topic,
              epoch: c.epoch,
              lastSeq: c.lastSeq,
              replayedCount: 0,
            })
          ),
        })
      );
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind === FRAME_KIND.SYNC_HELLO) {
          replyReplayComplete(f.payload);
          continue;
        }
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        handleProjectOp(req.reqId, req.op);
        handleSessionOp(req.reqId, req.op, req.payload);
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: {
      getString: (k) => storage.get(k) ?? null,
      setString: (k, v) => void storage.set(k, v),
      remove: (k) => void storage.delete(k),
    },
    hostUI: { setColorScheme() {}, async copyToClipboard() {}, notify() {} },
    link,
    secureStorage: {
      async hasKey() {
        return false;
      },
      async setSecret() {},
      async deleteSecret() {},
    },
    trust: {
      async publicKey() {
        return "00".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "00".repeat(32),
          signatureHex: "sig",
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: false,
    supportsLocalPty: false,
    supportsFilePicker: false,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };
  return { native, capabilities, mergeRequests };
}

describe("Project Main Chat & Multi-Thread Worktree Lifecycle", () => {
  it("separates quick chats from project main/thread sessions and handles merge cleanup", async () => {
    const env = createProjectThreadsTestEnv();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().activeSessionId).toBe("sess-quick");
    expect(graph.getState().activeProjectId).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "project.create",
      name: "Alpha",
      dir: "/tmp/alpha",
      coordinatorCli: "claude",
    });
    expect(graph.getState().activeProjectId).toBe("proj-1");
    expect(graph.getState().activeSessionId).toBe("sess-main-1");

    await graph.dispatcher.dispatch({
      kind: "session.create",
      projectId: "proj-1",
      parentSessionId: "sess-main-1",
      useWorktree: true,
      title: "Thread #1",
    });
    expect(graph.getState().activeSessionId).toBe("sess-thread-1");
    expect(graph.getState().activeProjectId).toBe("proj-1");
    expect(graph.getState().diffs).toHaveLength(1);

    await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-quick" });
    expect(graph.getState().activeProjectId).toBeNull();
    expect(graph.getState().diffs).toHaveLength(0);

    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-1" });
    expect(graph.getState().activeSessionId).toBe("sess-main-1");

    await graph.dispatcher.dispatch({
      kind: "session.merge",
      sessionId: "sess-thread-1",
      cleanupWorktree: true,
    });
    expect(env.mergeRequests).toEqual([{ sessionId: "sess-thread-1", cleanupWorktree: true }]);
    expect(graph.getState().activeSessionId).toBe("sess-main-1");
    expect(graph.getState().sessions.find((s) => s.id === "sess-thread-1")?.archived).toBe(true);
    graph.dispose();
  });

  it("preserves thread and surfaces conflict toast when merge detects conflicts", async () => {
    const env = createProjectThreadsTestEnv({ conflictMerge: true });
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({
      kind: "project.create",
      name: "Alpha",
      dir: "/tmp/alpha",
      coordinatorCli: "claude",
    });
    await graph.dispatcher.dispatch({
      kind: "session.create",
      projectId: "proj-1",
      parentSessionId: "sess-main-1",
      useWorktree: true,
      title: "Thread #1",
    });
    await graph.dispatcher.dispatch({
      kind: "session.merge",
      sessionId: "sess-thread-1",
      cleanupWorktree: true,
    });
    expect(graph.getState().toastMessage).toContain("src/index.ts");
    expect(graph.getState().sessions.find((s) => s.id === "sess-thread-1")?.archived).toBe(false);
    graph.dispose();
  });
});
