import { describe, expect, it } from "vitest";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksRequestSchema,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectDiffResponseSchema,
  ReplayCompletePayloadSchema,
  RevertSessionRequestSchema,
  RevertSessionResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionImportApplyRequestSchema,
  SessionImportApplyResponseSchema,
  SessionImportPreviewRequestSchema,
  SessionImportPreviewResponseSchema,
  SessionRevertedPayloadSchema,
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph, parseExternalAppIntent, parseIntentAtBoundary } from "./index";

type RpcResponder = (req: RpcRequest) => Uint8Array | null;

function createWave2cHarness(customHandler?: RpcResponder) {
  const storageMap = new Map<string, string>();
  const cacheMap = new Map<string, ArrayBuffer>();
  const listeners = new Set<(frame: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];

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
    opts?: { readonly topic?: SyncTopic; readonly seq?: bigint; readonly sessionId?: string }
  ) => {
    emitToClient(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: opts?.topic ?? SyncTopic.SESSIONS,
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

  const defaultRpcHandlers: Readonly<Record<number, RpcResponder>> = {
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          sessions: [
            { id: "sess-1", title: "Main Thread", projectId: "proj-1", toolId: "claude" },
            { id: "sess-2", title: "Other Thread", projectId: "proj-1", toolId: "codex" },
          ],
          projects: [
            {
              id: "proj-1",
              name: "Solir",
              dir: "/tmp/solir",
              branch: "main",
              coordinatorTool: "claude",
              isGitRepo: true,
              mainSessionId: "sess-1",
            },
          ],
        })
      ),
    [ClefOp.SESSION_LOAD_BLOCKS]: () =>
      toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, { blocks: [], hasMore: false, latestSeq: 0n })
      ),
    [ClefOp.PROJECT_DIFF]: () =>
      toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_FILES]: () =>
      toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_THREADS]: () =>
      toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, { threads: [] })),
  };

  const handleFrame = (f: ReturnType<typeof decodeBinaryFramesChunked>["frames"][number]) => {
    if (f.kind === FRAME_KIND.SYNC_HELLO) {
      const hello = decodeProtoFrame(SyncHelloSchema, f);
      for (const cursor of hello.cursors) {
        emitReplayComplete(cursor.topic, cursor.lastSeq);
      }
      return;
    }
    if (f.kind !== FRAME_KIND.RPC_REQ) return;
    const req = decodeProtoFrame(RpcRequestSchema, f);
    sentRequests.push(req);
    const payload = customHandler?.(req) ?? defaultRpcHandlers[req.op]?.(req) ?? null;
    if (payload !== null) {
      replyOk(req.reqId, payload);
    }
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        handleFrame(f);
      }
    },
    onFrame(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };

  const native: NativeModules = {
    cache: {
      async get(h) {
        return cacheMap.get(h) ?? null;
      },
      async put(h, b) {
        cacheMap.set(h, b);
      },
      async evict(h) {
        cacheMap.delete(h);
      },
    },
    storage: {
      getString: (k) => storageMap.get(k) ?? null,
      setString: (k, v) => {
        storageMap.set(k, v);
      },
      remove: (k) => {
        storageMap.delete(k);
      },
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
        return "22".repeat(32);
      },
      async authorize() {
        return {
          grantScope: "once",
          publicKeyHex: "22".repeat(32),
          signatureHex: "cd".repeat(64),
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

  const graph = createObjectGraph({
    native,
    capabilities,
    seedBlocks: {
      "sess-1": [
        {
          id: "blk-1",
          sessionId: "sess-1",
          role: "user",
          kind: "text",
          content: "First prompt",
          createdAt: "2026-12-14T10:00:00Z",
          meta: { checkpointId: "cp-1", eventSeq: 1, hasGitCheckpoint: true },
        },
        {
          id: "blk-2",
          sessionId: "sess-1",
          role: "assistant",
          kind: "text",
          content: "First answer",
          createdAt: "2026-12-14T10:00:05Z",
        },
        {
          id: "blk-3",
          sessionId: "sess-1",
          role: "user",
          kind: "text",
          content: "Second prompt",
          createdAt: "2026-12-14T10:01:00Z",
          meta: { checkpointId: "cp-2", eventSeq: 3, hasGitCheckpoint: true },
        },
      ],
      "sess-2": [
        {
          id: "blk-other-1",
          sessionId: "sess-2",
          role: "user",
          kind: "text",
          content: "Unrelated session message",
          createdAt: "2026-12-14T10:02:00Z",
        },
      ],
    },
  });

  return { graph, sentRequests, emitSyncDelta };
}

describe("Wave 2C Stave plumbing", () => {
  it("parses session.revert, session.loadBlocks, sessionImport.preview, and sessionImport.apply at L0 boundary", () => {
    const extRevert = parseExternalAppIntent({
      kind: "session.revert",
      sessionId: "sess-1",
      checkpointId: "cp-1",
      upToSeq: 3,
      revertGit: true,
      revertChat: true,
    });
    expect(extRevert.kind).toBe("session.revert");

    const parsedRevert = parseIntentAtBoundary(extRevert);
    expect(parsedRevert.ok).toBe(true);

    const rejectedNoMode = parseIntentAtBoundary({
      kind: "session.revert",
      sessionId: "sess-1",
      checkpointId: "cp-1",
      revertGit: false,
      revertChat: false,
    });
    expect(rejectedNoMode.ok).toBe(false);

    const rejectedNoTarget = parseIntentAtBoundary({
      kind: "session.revert",
      sessionId: "sess-1",
      revertGit: true,
      revertChat: true,
    });
    expect(rejectedNoTarget.ok).toBe(false);

    const extLoad = parseExternalAppIntent({
      kind: "session.loadBlocks",
      sessionId: "sess-child-1",
      force: true,
    });
    expect(parseIntentAtBoundary(extLoad).ok).toBe(true);

    const extPreview = parseExternalAppIntent({
      kind: "sessionImport.preview",
      sources: ["claude", "codex", "antigravity"],
    });
    expect(parseIntentAtBoundary(extPreview).ok).toBe(true);

    const extApply = parseExternalAppIntent({
      kind: "sessionImport.apply",
      candidateIds: ["ext-1", "ext-2"],
      targetProjectId: "proj-1",
    });
    expect(parseIntentAtBoundary(extApply).ok).toBe(true);

    const emptyApply = parseIntentAtBoundary({
      kind: "sessionImport.apply",
      candidateIds: [],
    });
    expect(emptyApply.ok).toBe(false);
  });

  it("reverts chat and code, clears stale blocks, reloads blocks, refreshes diff, and restores prompt draft", async () => {
    let loadCount = 0;
    const { graph, sentRequests } = createWave2cHarness((req) => {
      if (req.op === ClefOp.SESSION_REVERT) {
        const input = fromBinary(RevertSessionRequestSchema, req.payload);
        expect(input.sessionId).toBe("sess-1");
        expect(input.checkpointId).toBe("cp-1");
        expect(input.upToSeq).toBe(1n);
        expect(input.revertGit).toBe(true);
        expect(input.revertChat).toBe(true);
        return toBinary(
          RevertSessionResponseSchema,
          create(RevertSessionResponseSchema, {
            sessionId: "sess-1",
            revertedSeq: 1n,
            restoredTreeSha: "deadbeef1234",
            filesRestored: 2,
            restoredPrompt: "Second prompt",
            gitReverted: true,
            chatReverted: true,
          })
        );
      }
      if (req.op === ClefOp.SESSION_LOAD_BLOCKS) {
        loadCount += 1;
        return toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, {
            sessionId: "sess-1",
            latestSeq: 1n,
            hasMore: false,
            blocks: [
              {
                id: "blk-1",
                sessionId: "sess-1",
                role: PbStreamBlockRole.USER,
                kind: PbStreamBlockKind.TEXT,
                content: "First prompt",
                createdAt: "2026-12-14T10:00:00Z",
                meta: {
                  checkpointId: "cp-1",
                  eventSeq: 1n,
                  hasGitCheckpoint: true,
                },
              },
            ],
          })
        );
      }
      if (req.op === ClefOp.PROJECT_DIFF) {
        return toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: "proj-1",
            files: [{ path: "src/app.ts", added: 1, deleted: 4, patch: "@@ -1,4 +1,1 @@" }],
          })
        );
      }
      return null;
    });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    sentRequests.length = 0;
    loadCount = 0;

    await graph.dispatcher.dispatch({
      kind: "session.revert",
      sessionId: "sess-1",
      checkpointId: "cp-1",
      upToSeq: 1,
      revertGit: true,
      revertChat: true,
    });

    const st = graph.getState();
    expect(st.sessionReverting).toBe(false);
    expect(loadCount).toBe(1);
    expect(st.blockIdsBySession["sess-1"]).toEqual(["blk-1"]);
    expect(st.blocksById["blk-2"]).toBeUndefined();
    expect(st.blocksById["blk-3"]).toBeUndefined();
    expect(st.blocksById["blk-1"]?.meta?.checkpointId).toBe("cp-1");
    expect(st.blocksById["blk-1"]?.meta?.eventSeq).toBe(1);
    expect(st.blocksById["blk-1"]?.meta?.hasGitCheckpoint).toBe(true);
    expect(st.composerDraftSeed).toBe("Second prompt");
    expect(st.composerDraftNonce).toBe(1);
    expect(st.diffs).toHaveLength(1);
    expect(st.diffs[0]?.path).toBe("src/app.ts");
    expect(sentRequests.map((r) => r.op)).toEqual([
      ClefOp.SESSION_REVERT,
      ClefOp.SESSION_LOAD_BLOCKS,
      ClefOp.PROJECT_DIFF,
    ]);

    graph.dispose();
  });

  it("skips diff refresh and draft overwrite on chat-only revert with empty restoredPrompt", async () => {
    const { graph, sentRequests } = createWave2cHarness((req) => {
      if (req.op === ClefOp.SESSION_REVERT) {
        return toBinary(
          RevertSessionResponseSchema,
          create(RevertSessionResponseSchema, {
            sessionId: "sess-1",
            revertedSeq: 2n,
            restoredPrompt: "",
            gitReverted: false,
            chatReverted: true,
          })
        );
      }
      return null;
    });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "composer.seedDraft", text: "Existing draft" });
    sentRequests.length = 0;

    await graph.dispatcher.dispatch({
      kind: "session.revert",
      sessionId: "sess-1",
      upToSeq: 2,
      revertGit: false,
      revertChat: true,
    });

    expect(sentRequests.map((r) => r.op)).toEqual([
      ClefOp.SESSION_REVERT,
      ClefOp.SESSION_LOAD_BLOCKS,
    ]);
    expect(graph.getState().composerDraftSeed).toBe("Existing draft");

    graph.dispose();
  });

  it("evicts stale session blocks on SYNC_DELTA_OP_SESSION_REVERTED without touching other sessions", async () => {
    const { graph, emitSyncDelta } = createWave2cHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    expect(graph.getState().blockIdsBySession["sess-1"]).toEqual(["blk-1", "blk-2", "blk-3"]);
    expect(graph.getState().blocksById["blk-other-1"]).toBeDefined();

    emitSyncDelta(
      SyncDeltaOp.SESSION_REVERTED,
      toBinary(
        SessionRevertedPayloadSchema,
        create(SessionRevertedPayloadSchema, {
          sessionId: "sess-1",
          revertedSeq: 1n,
          checkpointId: "cp-1",
          gitReverted: true,
          chatReverted: true,
        })
      ),
      { topic: SyncTopic.SESSIONS, seq: 1n, sessionId: "sess-1" }
    );

    const st = graph.getState();
    expect(st.blockIdsBySession["sess-1"]).toBeUndefined();
    expect(st.blocksById["blk-1"]).toBeUndefined();
    expect(st.blocksById["blk-2"]).toBeUndefined();
    expect(st.loadedSessionIds["sess-1"]).toBeUndefined();
    expect(st.lastSeqBySession["sess-1"]).toBe(1);
    expect(st.blockIdsBySession["sess-2"]).toEqual(["blk-other-1"]);
    expect(st.blocksById["blk-other-1"]).toBeDefined();

    graph.dispose();
  });

  it("maps extended SubagentActivity fields and loads child session blocks via session.loadBlocks", async () => {
    const { graph, emitSyncDelta, sentRequests } = createWave2cHarness((req) => {
      if (req.op === ClefOp.SESSION_LOAD_BLOCKS) {
        const input = fromBinary(LoadSessionBlocksRequestSchema, req.payload);
        if (input.sessionId === "sess-child-1") {
          return toBinary(
            LoadSessionBlocksResponseSchema,
            create(LoadSessionBlocksResponseSchema, {
              sessionId: "sess-child-1",
              latestSeq: 2n,
              hasMore: false,
              blocks: [
                {
                  id: "child-blk-1",
                  sessionId: "sess-child-1",
                  role: PbStreamBlockRole.ASSISTANT,
                  kind: PbStreamBlockKind.TEXT,
                  content: "Audit complete with zero issues.",
                  createdAt: "2026-12-14T10:05:00Z",
                },
              ],
            })
          );
        }
      }
      return null;
    });

    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    sentRequests.length = 0;

    emitSyncDelta(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          id: "sub-1",
          parentSessionId: "sess-1",
          childSessionId: "sess-child-1",
          role: "Security Reviewer",
          toolId: "codex",
          model: "gpt-5.4",
          status: SubagentStatus.COMPLETED,
          summary: "Checked sandbox rules",
          prompt: "Audit internal/sandbox for path traversal",
          output: "All checks passed",
          startedAtUnixMs: 1765710000000n,
          durationMs: 3250n,
          inputTokens: 4200n,
          outputTokens: 810n,
          toolCalls: ["read_file(internal/sandbox/policy.go)", "go_test(./internal/sandbox/...)"],
          updatedAt: "2026-12-14T10:05:00Z",
        })
      ),
      { topic: SyncTopic.ORCHESTRATION, seq: 1n, sessionId: "sess-1" }
    );

    const sub = graph.getState().subagentsBySession["sess-1"]?.[0];
    expect(sub?.prompt).toBe("Audit internal/sandbox for path traversal");
    expect(sub?.output).toBe("All checks passed");
    expect(sub?.startedAtUnixMs).toBe(1765710000000);
    expect(sub?.durationMs).toBe(3250);
    expect(sub?.inputTokens).toBe(4200);
    expect(sub?.outputTokens).toBe(810);
    expect(sub?.toolCalls).toEqual([
      "read_file(internal/sandbox/policy.go)",
      "go_test(./internal/sandbox/...)",
    ]);

    await graph.dispatcher.dispatch({ kind: "session.loadBlocks", sessionId: "sess-child-1" });
    expect(graph.getState().blockIdsBySession["sess-child-1"]).toEqual(["child-blk-1"]);
    expect(graph.getState().blocksById["child-blk-1"]?.content).toBe(
      "Audit complete with zero issues."
    );
    expect(sentRequests.filter((r) => r.op === ClefOp.SESSION_LOAD_BLOCKS)).toHaveLength(1);

    await graph.dispatcher.dispatch({ kind: "session.loadBlocks", sessionId: "sess-child-1" });
    expect(sentRequests.filter((r) => r.op === ClefOp.SESSION_LOAD_BLOCKS)).toHaveLength(1);

    await graph.dispatcher.dispatch({
      kind: "session.loadBlocks",
      sessionId: "sess-child-1",
      force: true,
    });
    expect(sentRequests.filter((r) => r.op === ClefOp.SESSION_LOAD_BLOCKS)).toHaveLength(2);

    graph.dispose();
  });

  it("previews and applies external CLI session history imports cleanly", async () => {
    const { graph, sentRequests } = createWave2cHarness((req) => {
      if (req.op === ClefOp.SESSION_IMPORT_PREVIEW) {
        const input = fromBinary(SessionImportPreviewRequestSchema, req.payload);
        expect(input.sources).toEqual(["claude", "codex", "antigravity"]);
        return toBinary(
          SessionImportPreviewResponseSchema,
          create(SessionImportPreviewResponseSchema, {
            discoveryGranted: true,
            candidates: [
              {
                id: "ext-claude-1",
                source: "claude",
                title: "Refactor auth middleware",
                sourcePath: "/Users/dev/.claude/projects/solir/session-1.jsonl",
                projectCwd: "/Users/dev/projects/solir",
                messageCount: 14,
                preview: "Let us migrate session tokens to Ed25519...",
                updatedAtUnix: 1765710000n,
                alreadyImported: false,
              },
              {
                id: "ext-codex-2",
                source: "codex",
                title: "Fix diff viewer",
                sourcePath: "/Users/dev/.codex/sessions/session-2.jsonl",
                projectCwd: "/Users/dev/projects/solir",
                messageCount: 8,
                preview: "Split diff scrolling jumps on resize...",
                updatedAtUnix: 1765710100n,
                alreadyImported: true,
              },
            ],
          })
        );
      }
      if (req.op === ClefOp.SESSION_IMPORT_APPLY) {
        const input = fromBinary(SessionImportApplyRequestSchema, req.payload);
        expect(input.candidateIds).toEqual(["ext-claude-1"]);
        expect(input.targetProjectId).toBe("proj-1");
        return toBinary(
          SessionImportApplyResponseSchema,
          create(SessionImportApplyResponseSchema, {
            importedCount: 1,
            skippedCount: 0,
            createdSessionIds: ["sess-imported-1"],
            warnings: [],
          })
        );
      }
      return null;
    });

    await graph.dispatcher.dispatch({
      kind: "sessionImport.preview",
      sources: ["claude", "codex", "antigravity"],
    });

    const afterPreview = graph.getState();
    expect(afterPreview.externalSessionImportBusy).toBe(false);
    expect(afterPreview.externalSessionDiscoveryGranted).toBe(true);
    expect(afterPreview.externalSessionCandidates).toHaveLength(2);
    expect(afterPreview.externalSessionCandidates[0]?.messageCount).toBe(14);
    expect(afterPreview.externalSessionCandidates[0]?.alreadyImported).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "sessionImport.apply",
      candidateIds: ["ext-claude-1"],
      targetProjectId: "proj-1",
    });

    const afterApply = graph.getState();
    expect(afterApply.externalSessionImportBusy).toBe(false);
    expect(afterApply.lastSessionImportResult).toEqual({
      importedCount: 1,
      skippedCount: 0,
      createdSessionIds: ["sess-imported-1"],
      warnings: [],
    });
    expect(afterApply.externalSessionCandidates[0]?.alreadyImported).toBe(true);
    expect(sentRequests.map((r) => r.op)).toEqual([
      ClefOp.SESSION_IMPORT_PREVIEW,
      ClefOp.SESSION_IMPORT_APPLY,
    ]);

    graph.dispose();
  });
});
