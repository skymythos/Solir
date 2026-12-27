import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  FRAME_KIND,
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
  SubagentActivitySchema,
  SubagentStatus,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncHelloSchema,
  SyncTopic,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RevertSessionRequest,
  type RpcRequest,
  type StreamBlock,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { StaveProvider } from "../primitives/StaveContext";
import { StreamBlockRow } from "../components/conversation/StreamBlockRow";
import { ConfigImportPanel } from "../components/workspace/ConfigImportPanel";
import { OrchestrationStatusStrip } from "../components/conversation/OrchestrationStatusStrip";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

afterEach(cleanup);

interface Wave2cUiHarnessOptions {
  readonly discoveryGranted?: boolean;
  readonly seedBlocks?: Readonly<Record<string, readonly StreamBlock[]>>;
}

function makeWave2cUiGraph(opts: Wave2cUiHarnessOptions = {}) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentRequests: RpcRequest[] = [];
  const revertCalls: RevertSessionRequest[] = [];
  const discoveryGranted = opts.discoveryGranted ?? true;

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const respond = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const emitSyncDelta = (
    op: SyncDeltaOp,
    payload: Uint8Array,
    meta?: { readonly topic?: SyncTopic; readonly seq?: bigint; readonly sessionId?: string }
  ) => {
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: meta?.topic ?? SyncTopic.ORCHESTRATION,
        epoch: 1n,
        seq: meta?.seq ?? 0n,
        op,
        sessionId: meta?.sessionId ?? "sess-1",
        payload,
      })
    );
  };

  const rpcHandlers: Readonly<Record<number, (req: RpcRequest) => Uint8Array>> = {
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          sessions: [
            { id: "sess-1", title: "Main Session", projectId: "proj-1", toolId: "claude" },
            {
              id: "sess-child-1",
              title: "Subagent Security Audit",
              projectId: "proj-1",
              parentSessionId: "sess-1",
              toolId: "codex",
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
              mainSessionId: "sess-1",
            },
          ],
        })
      ),
    [ClefOp.SESSION_REVERT]: (req) => {
      const parsed = fromBinary(RevertSessionRequestSchema, req.payload);
      revertCalls.push(parsed);
      let restoredPrompt = "";
      if (parsed.revertChat) {
        restoredPrompt = "Restored user prompt for editing";
      }
      return toBinary(
        RevertSessionResponseSchema,
        create(RevertSessionResponseSchema, {
          sessionId: parsed.sessionId,
          revertedSeq: parsed.upToSeq,
          restoredTreeSha: "abc1234",
          filesRestored: 1,
          restoredPrompt,
          gitReverted: parsed.revertGit,
          chatReverted: parsed.revertChat,
        })
      );
    },
    [ClefOp.SESSION_LOAD_BLOCKS]: (req) => {
      const parsed = fromBinary(LoadSessionBlocksRequestSchema, req.payload);
      if (parsed.sessionId === "sess-child-1") {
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
                role: PbStreamBlockRole.USER,
                kind: PbStreamBlockKind.TEXT,
                content: "Inspect sandbox policy guards",
                createdAt: "2026-12-14T10:00:00Z",
              },
              {
                id: "child-blk-2",
                sessionId: "sess-child-1",
                role: PbStreamBlockRole.ASSISTANT,
                kind: PbStreamBlockKind.TEXT,
                content: "Verified zero path escape vectors.",
                createdAt: "2026-12-14T10:00:03Z",
              },
            ],
          })
        );
      }
      return toBinary(
        LoadSessionBlocksResponseSchema,
        create(LoadSessionBlocksResponseSchema, {
          sessionId: parsed.sessionId,
          latestSeq: 1n,
          hasMore: false,
          blocks: [
            {
              id: "blk-git",
              sessionId: parsed.sessionId,
              role: PbStreamBlockRole.USER,
              kind: PbStreamBlockKind.TEXT,
              content: "Implement turn revert checkpoint dialog",
              createdAt: "2026-12-14T10:00:00Z",
              meta: {
                checkpointId: "cp-git-1",
                eventSeq: 2n,
                hasGitCheckpoint: true,
              },
            },
          ],
        })
      );
    },
    [ClefOp.PROJECT_DIFF]: () =>
      toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_FILES]: () =>
      toBinary(ListFilesResponseSchema, create(ListFilesResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_THREADS]: () =>
      toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, { threads: [] })),
    [ClefOp.SESSION_IMPORT_PREVIEW]: () => {
      if (!discoveryGranted) {
        return toBinary(
          SessionImportPreviewResponseSchema,
          create(SessionImportPreviewResponseSchema, {
            discoveryGranted: false,
            candidates: [],
          })
        );
      }
      return toBinary(
        SessionImportPreviewResponseSchema,
        create(SessionImportPreviewResponseSchema, {
          discoveryGranted: true,
          candidates: [
            {
              id: "cand-claude-1",
              source: "claude",
              title: "Migrate Clef framing",
              sourcePath: "/Users/dev/.claude/projects/solir/s1.jsonl",
              projectCwd: "/Users/dev/projects/solir",
              messageCount: 18,
              preview: "Update binary frame header parsing for v2.",
              updatedAtUnix: 1765710000n,
              alreadyImported: false,
            },
            {
              id: "cand-codex-2",
              source: "codex",
              title: "Audit PTY sandbox",
              sourcePath: "/Users/dev/.codex/sessions/s2.jsonl",
              projectCwd: "/Users/dev/projects/solir",
              messageCount: 9,
              preview: "Ensure host shell requires explicit grant.",
              updatedAtUnix: 1765710500n,
              alreadyImported: true,
            },
          ],
        })
      );
    },
    [ClefOp.SESSION_IMPORT_APPLY]: (req) => {
      const parsed = fromBinary(SessionImportApplyRequestSchema, req.payload);
      return toBinary(
        SessionImportApplyResponseSchema,
        create(SessionImportApplyResponseSchema, {
          importedCount: parsed.candidateIds.length,
          skippedCount: 0,
          createdSessionIds: ["sess-imported-99"],
          warnings: [],
        })
      );
    },
  };

  const handleFrame = (f: ReturnType<typeof decodeBinaryFramesChunked>["frames"][number]) => {
    if (f.kind === FRAME_KIND.SYNC_HELLO) {
      const hello = decodeProtoFrame(SyncHelloSchema, f);
      for (const cursor of hello.cursors) {
        emitSyncDelta(
          SyncDeltaOp.REPLAY_COMPLETE,
          toBinary(
            ReplayCompletePayloadSchema,
            create(ReplayCompletePayloadSchema, {
              topic: cursor.topic,
              epoch: 1n,
              lastSeq: cursor.lastSeq,
              replayedCount: 0,
            })
          ),
          { topic: cursor.topic, seq: cursor.lastSeq, sessionId: "" }
        );
      }
      return;
    }
    if (f.kind !== FRAME_KIND.RPC_REQ) return;
    const req = decodeProtoFrame(RpcRequestSchema, f);
    sentRequests.push(req);
    const handler = rpcHandlers[req.op];
    if (handler) {
      respond(req.reqId, handler(req));
      return;
    }
    respond(req.reqId, new Uint8Array());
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
      async get() {
        return null;
      },
      async put() {},
      async evict() {},
    },
    storage: { getString: () => null, setString: () => {}, remove: () => {} },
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
    seedBlocks: opts.seedBlocks,
  });

  return { graph, sentRequests, revertCalls, emitSyncDelta };
}

describe("Wave 2C UI components", () => {
  it("opens RevertCheckpointDialog with all 3 modes when hasGitCheckpoint is true and restores draft prompt", async () => {
    const { graph, revertCalls } = makeWave2cUiGraph({
      seedBlocks: {
        "sess-1": [
          {
            id: "blk-git",
            sessionId: "sess-1",
            role: "user",
            kind: "text",
            content: "Implement turn revert checkpoint dialog",
            createdAt: "2026-12-14T10:00:00Z",
            meta: {
              checkpointId: "cp-git-1",
              eventSeq: 2,
              hasGitCheckpoint: true,
            },
          },
          {
            id: "blk-chat-only",
            sessionId: "sess-1",
            role: "user",
            kind: "text",
            content: "Explain the architecture",
            createdAt: "2026-12-14T10:01:00Z",
            meta: {
              eventSeq: 5,
              hasGitCheckpoint: false,
            },
          },
          {
            id: "blk-no-cp",
            sessionId: "sess-1",
            role: "user",
            kind: "text",
            content: "Plain message without checkpoint metadata",
            createdAt: "2026-12-14T10:02:00Z",
          },
        ],
      },
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const noCpView = render(
      <StaveProvider graph={graph}>
        <StreamBlockRow blockId="blk-no-cp" />
      </StaveProvider>
    );
    expect(noCpView.queryByTestId("solir-user-revert-btn")).toBeNull();
    noCpView.unmount();

    const chatOnlyView = render(
      <StaveProvider graph={graph}>
        <StreamBlockRow blockId="blk-chat-only" />
      </StaveProvider>
    );
    fireEvent.click(chatOnlyView.getByTestId("solir-user-revert-btn"));
    expect(chatOnlyView.getByTestId("solir-revert-checkpoint-dialog")).toBeTruthy();
    expect(chatOnlyView.queryByTestId("solir-revert-chat-and-code-btn")).toBeNull();
    expect(chatOnlyView.queryByTestId("solir-revert-code-only-btn")).toBeNull();
    expect(chatOnlyView.getByTestId("solir-revert-chat-only-btn")).toBeTruthy();
    chatOnlyView.unmount();

    const view = render(
      <StaveProvider graph={graph}>
        <StreamBlockRow blockId="blk-git" />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-user-revert-btn"));
    expect(view.getByTestId("solir-revert-snippet").textContent).toContain(
      "Implement turn revert checkpoint dialog"
    );
    fireEvent.click(view.getByTestId("solir-revert-chat-and-code-btn"));

    await waitFor(() => {
      expect(revertCalls).toHaveLength(1);
    });
    expect(revertCalls[0]?.checkpointId).toBe("cp-git-1");
    expect(revertCalls[0]?.revertGit).toBe(true);
    expect(revertCalls[0]?.revertChat).toBe(true);
    expect(graph.getState().composerDraft).toBe("Restored user prompt for editing");

    fireEvent.click(view.getByTestId("solir-user-revert-btn"));
    fireEvent.click(view.getByTestId("solir-revert-code-only-btn"));
    await waitFor(() => {
      expect(revertCalls).toHaveLength(2);
    });
    expect(revertCalls[1]?.revertGit).toBe(true);
    expect(revertCalls[1]?.revertChat).toBe(false);

    fireEvent.click(view.getByTestId("solir-user-revert-btn"));
    fireEvent.click(view.getByTestId("solir-revert-chat-only-btn"));
    await waitFor(() => {
      expect(revertCalls).toHaveLength(3);
    });
    expect(revertCalls[2]?.revertGit).toBe(false);
    expect(revertCalls[2]?.revertChat).toBe(true);

    graph.dispose();
  });

  it("never renders Revert action on assistant reply blocks even with checkpoint metadata", async () => {
    const { graph } = makeWave2cUiGraph({
      seedBlocks: {
        "sess-1": [
          {
            id: "blk-assistant",
            sessionId: "sess-1",
            role: "assistant",
            kind: "text",
            content: "Assistant response with checkpoint metadata",
            createdAt: "2026-12-14T10:03:00Z",
            meta: {
              checkpointId: "cp-git-1",
              eventSeq: 3,
              hasGitCheckpoint: true,
            },
          },
        ],
      },
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    const assistantView = render(
      <StaveProvider graph={graph}>
        <StreamBlockRow blockId="blk-assistant" />
      </StaveProvider>
    );
    expect(assistantView.queryByTestId("solir-assistant-revert-btn")).toBeNull();
    expect(assistantView.queryByTestId("solir-user-revert-btn")).toBeNull();
    expect(assistantView.queryByRole("button", { name: /revert/i })).toBeNull();
    assistantView.unmount();

    graph.dispose();
  });

  it("opens SubagentInspectorDrawer with telemetry, tool trace, child block preview, and jumps to child thread", async () => {
    const { graph, emitSyncDelta, sentRequests } = makeWave2cUiGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    sentRequests.length = 0;

    emitSyncDelta(
      SyncDeltaOp.SUBAGENT_UPDATED,
      toBinary(
        SubagentActivitySchema,
        create(SubagentActivitySchema, {
          id: "sub-audit",
          parentSessionId: "sess-1",
          childSessionId: "sess-child-1",
          role: "Sandbox Auditor",
          toolId: "codex",
          model: "gpt-5.4",
          status: SubagentStatus.COMPLETED,
          summary: "Audited filesystem sandbox boundaries",
          prompt: "Verify protected paths cannot be bypassed by child workers",
          output: "All 18 boundary assertions passed",
          durationMs: 2450n,
          inputTokens: 1200n,
          outputTokens: 340n,
          toolCalls: ["read_file(internal/sandbox/paths.go)", "run_tests(sandbox)"],
          updatedAt: "2026-12-14T10:10:00Z",
        })
      ),
      { topic: SyncTopic.ORCHESTRATION, seq: 1n, sessionId: "sess-1" }
    );

    const view = render(
      <StaveProvider graph={graph}>
        <OrchestrationStatusStrip />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-subagent-row-sub-audit"));

    await waitFor(() => {
      expect(view.getByTestId("solir-subagent-inspector-drawer")).toBeTruthy();
      expect(view.getByTestId("solir-subagent-child-block-child-blk-2")).toBeTruthy();
    });

    expect(view.getByTestId("solir-subagent-metrics").textContent).toContain("2.5s");
    expect(view.getByTestId("solir-subagent-metrics").textContent).toContain("1,200");
    expect(view.getByTestId("solir-subagent-metrics").textContent).toContain("340");
    expect(view.getByTestId("solir-subagent-prompt").textContent).toContain(
      "Verify protected paths cannot be bypassed by child workers"
    );
    expect(view.getByTestId("solir-subagent-tool-calls").textContent).toContain(
      "read_file(internal/sandbox/paths.go)"
    );
    expect(view.getByTestId("solir-subagent-tool-calls").textContent).toContain(
      "run_tests(sandbox)"
    );
    expect(view.getByTestId("solir-subagent-output").textContent).toContain(
      "All 18 boundary assertions passed"
    );
    expect(view.getByTestId("solir-subagent-child-block-child-blk-2").textContent).toContain(
      "Verified zero path escape vectors."
    );

    fireEvent.click(view.getByTestId("solir-subagent-open-child-btn"));
    await waitFor(() => {
      expect(graph.getState().activeSessionId).toBe("sess-child-1");
      expect(view.queryByTestId("solir-subagent-inspector-drawer")).toBeNull();
    });

    graph.dispose();
  });

  it("scans external CLI session history inside ConfigImportPanel and imports selected sessions", async () => {
    const { graph, sentRequests } = makeWave2cUiGraph({ discoveryGranted: true });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    sentRequests.length = 0;

    const view = render(
      <StaveProvider graph={graph}>
        <ConfigImportPanel />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-session-history-import-section")).toBeTruthy();
    fireEvent.click(view.getByTestId("solir-session-import-scan-btn"));

    await waitFor(() => {
      expect(view.getByTestId("solir-session-import-candidate-cand-claude-1")).toBeTruthy();
      expect(view.getByTestId("solir-session-import-candidate-cand-codex-2")).toBeTruthy();
    });

    const previewReq = sentRequests.find((r) => r.op === ClefOp.SESSION_IMPORT_PREVIEW);
    expect(previewReq).toBeTruthy();
    const decodedPreview = fromBinary(SessionImportPreviewRequestSchema, previewReq!.payload);
    expect(decodedPreview.sources).toEqual(["claude", "codex", "antigravity"]);

    expect(view.getByText("18 messages")).toBeTruthy();
    expect(view.getByTestId("solir-session-imported-cand-codex-2")).toBeTruthy();

    fireEvent.click(view.getByRole("checkbox", { name: "Migrate Clef framing" }));
    fireEvent.click(view.getByTestId("solir-session-import-apply-btn"));

    await waitFor(() => {
      expect(view.getByTestId("solir-session-import-apply-summary")).toBeTruthy();
      expect(view.getByTestId("solir-session-imported-cand-claude-1")).toBeTruthy();
    });

    const applyReq = sentRequests.find((r) => r.op === ClefOp.SESSION_IMPORT_APPLY);
    expect(applyReq).toBeTruthy();
    const decodedApply = fromBinary(SessionImportApplyRequestSchema, applyReq!.payload);
    expect(decodedApply.candidateIds).toEqual(["cand-claude-1"]);
    expect(decodedApply.targetProjectId).toBe("proj-1");

    graph.dispose();
  });

  it("displays discovery notice when external CLI session history scan is not granted", async () => {
    const { graph } = makeWave2cUiGraph({ discoveryGranted: false });

    const view = render(
      <StaveProvider graph={graph}>
        <ConfigImportPanel />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-session-import-scan-btn"));

    await waitFor(() => {
      expect(view.getByTestId("solir-session-import-discovery-needed")).toBeTruthy();
    });

    graph.dispose();
  });
});
