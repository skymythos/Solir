import { describe, expect, it } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  DeleteProjectRequestSchema,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectSchema,
  ReplayCompletePayloadSchema,
  PurgeArchivedSessionsRequestSchema,
  WorkspaceRemovalSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSchema,
  SetProjectArchivedRequestSchema,
  SetSessionArchivedRequestSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent } from "./index";

type MockServerSession = { title: string; toolId: string; archived: boolean };

function purgeMockArchivedSessions(
  serverSessions: Map<string, MockServerSession>,
  sessionIds: readonly string[]
): string[] {
  let targets: Set<string> | null = null;
  if (sessionIds.length > 0) {
    targets = new Set(sessionIds);
  }
  const deletedSessionIds: string[] = [];
  for (const [sid, sess] of serverSessions.entries()) {
    if (!sess.archived) continue;
    if (targets && !targets.has(sid)) continue;
    deletedSessionIds.push(sid);
    serverSessions.delete(sid);
  }
  return deletedSessionIds;
}

function createArchiveTestEnv() {
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const storageMap = new Map<string, string>();
  const purgeCalls: (readonly string[])[] = [];
  const serverSessions = new Map<string, MockServerSession>([
    ["s1", { title: "First", toolId: "claude", archived: false }],
    ["s2", { title: "Second", toolId: "codex", archived: false }],
    ["s3", { title: "Third", toolId: "agy", archived: true }],
    ["s4", { title: "Fourth", toolId: "claude", archived: true }],
  ]);

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const rpcHandlers: Readonly<Record<number, (reqId: string, payload: Uint8Array) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: 1n,
            sessions: Array.from(serverSessions.entries()).map(([id, s]) => ({
              id,
              title: s.title,
              toolId: s.toolId,
              archived: s.archived,
            })),
            projects: [
              {
                id: "p1",
                name: "Alpha",
                dir: "/tmp/alpha",
                branch: "main",
                coordinatorTool: "claude",
                archived: false,
              },
            ],
          })
        )
      );
    },
    [ClefOp.SESSION_SET_ARCHIVED]: (reqId, payload) => {
      const r = fromBinary(SetSessionArchivedRequestSchema, payload);
      const prev = serverSessions.get(r.sessionId) ?? {
        title: "First",
        toolId: "claude",
        archived: false,
      };
      serverSessions.set(r.sessionId, { ...prev, archived: r.archived });
      replyOk(
        reqId,
        toBinary(
          SessionSchema,
          create(SessionSchema, {
            id: r.sessionId,
            title: prev.title,
            toolId: prev.toolId,
            archived: r.archived,
          })
        )
      );
    },
    [ClefOp.SESSION_PURGE_ARCHIVED]: (reqId, payload) => {
      const r = fromBinary(PurgeArchivedSessionsRequestSchema, payload);
      purgeCalls.push(r.sessionIds);
      const deletedSessionIds = purgeMockArchivedSessions(serverSessions, r.sessionIds);
      replyOk(
        reqId,
        toBinary(WorkspaceRemovalSchema, create(WorkspaceRemovalSchema, { deletedSessionIds }))
      );
    },
    [ClefOp.PROJECT_SET_ARCHIVED]: (reqId, payload) => {
      const r = fromBinary(SetProjectArchivedRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          ProjectSchema,
          create(ProjectSchema, {
            id: r.projectId,
            name: "Alpha",
            dir: "/tmp/alpha",
            branch: "main",
            archived: r.archived,
          })
        )
      );
    },
    [ClefOp.PROJECT_DELETE]: (reqId, payload) => {
      const r = fromBinary(DeleteProjectRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          WorkspaceRemovalSchema,
          create(WorkspaceRemovalSchema, { deletedProjectId: r.projectId })
        )
      );
    },
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        rpcHandlers[req.op]?.(req.reqId, req.payload);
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
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => void storageMap.set(k, v),
      remove: (k) => void storageMap.delete(k),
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
        return "11".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "11".repeat(32),
          signatureHex: "ab".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {
      file: {
        async pickDirectory() {
          return "/tmp/demo";
        },
        async openInHost() {},
      },
    },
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
  return { native, capabilities, emit, purgeCalls };
}

describe("Session & Project Archive Lifecycle", () => {
  it("archives, restores, and deletes sessions and projects while updating activeSessionId", async () => {
    const graph = createObjectGraph(createArchiveTestEnv());
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().activeSessionId).toBe("s1");

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({ kind: "session.setArchived", sessionId: "s1", archived: true })
    );
    expect(graph.getState().sessions.find((s) => s.id === "s1")?.archived).toBe(true);
    expect(graph.getState().activeSessionId).toBe("s2");

    await graph.dispatcher.dispatch({
      kind: "session.setArchived",
      sessionId: "s1",
      archived: false,
    });
    expect(graph.getState().sessions.find((s) => s.id === "s1")?.archived).toBe(false);

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({ kind: "project.setArchived", projectId: "p1", archived: true })
    );
    expect(graph.getState().projects.find((p) => p.id === "p1")?.archived).toBe(true);

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({ kind: "project.delete", projectId: "p1" })
    );
    expect(graph.getState().projects).toHaveLength(0);
    graph.dispose();
  });

  it("purges archived sessions selectively or all and prunes per-session store state", async () => {
    const env = createArchiveTestEnv();
    const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().activeSessionId).toBe("s1");

    env.emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.UNSPECIFIED,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.ITEM_STARTED,
        payload: toBinary(
          StreamBlockSchema,
          create(StreamBlockSchema, {
            id: "blk-s1",
            sessionId: "s1",
            role: PbStreamBlockRole.ASSISTANT,
            kind: PbStreamBlockKind.TEXT,
            content: "hello",
            toolId: "claude",
          })
        ),
      })
    );
    env.emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.UNSPECIFIED,
        epoch: 1n,
        seq: 2n,
        op: SyncDeltaOp.ITEM_STARTED,
        payload: toBinary(
          StreamBlockSchema,
          create(StreamBlockSchema, {
            id: "blk-s3",
            sessionId: "s3",
            role: PbStreamBlockRole.ASSISTANT,
            kind: PbStreamBlockKind.TEXT,
            content: "unread",
            toolId: "agy",
          })
        ),
      })
    );

    expect(graph.getState().blocksById["blk-s1"]).toBeDefined();
    expect(graph.getState().blockIdsBySession["s1"]).toEqual(["blk-s1"]);
    expect(graph.getState().unreadBySession["s3"]).toBe(1);

    await graph.dispatcher.dispatch({
      kind: "session.setArchived",
      sessionId: "s1",
      archived: true,
    });
    expect(graph.getState().activeSessionId).toBe("s2");

    await graph.dispatcher.dispatch({ kind: "session.purgeArchived", sessionIds: [] });
    expect(env.purgeCalls).toHaveLength(0);

    await graph.dispatcher.dispatch(
      parseExternalAppIntent({ kind: "session.purgeArchived", sessionIds: ["s1", "s2"] })
    );
    expect(env.purgeCalls).toEqual([["s1", "s2"]]);
    expect(graph.getState().sessions.map((s) => s.id)).toEqual(["s2", "s3", "s4"]);
    expect(graph.getState().blocksById["blk-s1"]).toBeUndefined();
    expect(graph.getState().blockIdsBySession["s1"]).toBeUndefined();
    expect(graph.getState().activeSessionId).toBe("s2");

    await graph.dispatcher.dispatch(parseExternalAppIntent({ kind: "session.purgeArchived" }));
    expect(env.purgeCalls).toEqual([["s1", "s2"], []]);
    expect(graph.getState().sessions.map((s) => s.id)).toEqual(["s2"]);
    expect(graph.getState().unreadBySession["s3"]).toBeUndefined();
    expect(graph.getState().activeSessionId).toBe("s2");

    graph.dispose();
  });
});

it("applies deletion from another window once and releases the removed view", async () => {
  const env = createArchiveTestEnv();
  const graph = createObjectGraph({ native: env.native, capabilities: env.capabilities });
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "session.bootstrap" });
  await dispatch({ kind: "composer.seedDraft", text: "private draft" });
  const key = graph.getState().sessionViewKey;
  const topic = SyncTopic.SESSIONS;
  env.emit(
    encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
      topic,
      epoch: 1n,
      op: SyncDeltaOp.REPLAY_COMPLETE,
      payload: toBinary(
        ReplayCompletePayloadSchema,
        create(ReplayCompletePayloadSchema, { topic, epoch: 1n, lastSeq: 0n })
      ),
    })
  );
  const removal = encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
    topic,
    epoch: 1n,
    seq: 1n,
    op: SyncDeltaOp.WORKSPACE_ITEMS_REMOVED,
    payload: toBinary(
      WorkspaceRemovalSchema,
      create(WorkspaceRemovalSchema, { deletedSessionIds: ["s1"] })
    ),
  });
  env.emit(removal);
  expect(graph.getState()).toMatchObject({
    activeSessionId: "s2",
    activeProjectId: null,
    selectedCli: "codex",
    composerDraft: "",
  });
  expect(graph.getState().backgroundViews.has(key)).toBe(false);
  await dispatch({ kind: "composer.seedDraft", text: "keep" });
  env.emit(removal);
  expect(graph.getState().composerDraft).toBe("keep");
  graph.dispose();
});
