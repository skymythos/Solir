import { describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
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
  ListProjectArtifactsResponseSchema,
  ListThreadsResponseSchema,
  LoadSessionBlocksResponseSchema,
  PbStreamBlockKind,
  PbStreamBlockRole,
  ProjectDiffResponseSchema,
  ProjectMemoryResponseSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  ReadProjectArtifactRequestSchema,
  ReadProjectArtifactResponseSchema,
  ReplayCompletePayloadSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SendPromptResponseSchema,
  SetProjectMemoryRequestSchema,
  StreamBlockSchema,
  SyncDeltaOp,
  SyncDeltaSchema,
  SyncSnapshotSchema,
  SyncTopic,
  toArrayBuffer,
  toBinary,
  WorktreeCreateRequestSchema,
  WorktreeCreateResponseSchema,
  WorktreeListRequestSchema,
  WorktreeListResponseSchema,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import { createObjectGraph } from "@solir/stave";
import { RichDiffView, SolirWorkspace, StaveProvider, matchAdeShortcut } from "../index";

function makeAdeUiTestGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentPrompts: string[] = [];
  let persistedMemory = "# Shared Conventions\nAlways run make check-gate.";
  let memoryRevision = "rev-1";
  let mockThreads = [
    {
      id: "th-1",
      title: "Audit sandbox paths",
      status: "running",
      branch: "solir/audit",
      added: 12,
      deleted: 3,
    },
  ];
  let mockArtifacts = [
    {
      path: "reports/audit.md",
      title: "Security Audit Report",
      mediaType: "text/markdown",
      size: 128n,
      revision: "art-rev-1",
      producerThreadId: "th-1",
      producerTitle: "AuditThread",
      updatedAt: "2026-12-11T10:00:00Z",
      text: true,
    },
  ];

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
            daemonEpoch: BigInt(1),
            workspaceLayoutMode: "split",
            projects: [
              {
                id: "proj-core",
                name: "solir-core",
                dir: "/repo/solir-core",
                dirs: ["/repo/solir-core"],
                branch: "main",
                coordinatorTool: "claude",
                isGitRepo: true,
                archived: false,
              },
            ],
            sessions: [
              {
                id: "sess-1",
                title: "Fix worktree isolation",
                projectId: "proj-core",
                toolId: "claude",
                pendingApproval: true,
                updatedAt: "2026-12-10T18:55:00Z",
              },
              {
                id: "sess-2",
                title: "Quick brainstorm",
                projectId: "",
                toolId: "codex",
                pendingApproval: false,
                updatedAt: "2026-12-10T18:50:00Z",
              },
            ],
            approvals: [
              {
                approvalId: "ap-net-1",
                runId: "t-1",
                sessionId: "sess-1",
                projectId: "proj-core",
                title: "Allow npm registry egress",
                action: "CONNECT registry.npmjs.org:443",
                impactScope: "network",
                channel: "proxy",
                status: 1,
                riskLevel: 1,
                createdAt: "2026-12-10T18:54:00Z",
              },
            ],
          })
        )
      );
    },
    [ClefOp.SESSION_SEND]: (reqId, payload) => {
      sentPrompts.push(new TextDecoder().decode(payload));
      replyOk(
        reqId,
        toBinary(
          SendPromptResponseSchema,
          create(SendPromptResponseSchema, { runId: "run-ui-1", userEventSeq: 1n })
        )
      );
    },
    [ClefOp.SESSION_LOAD_BLOCKS]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          LoadSessionBlocksResponseSchema,
          create(LoadSessionBlocksResponseSchema, { blocks: [], latestSeq: 0n, hasMore: false })
        )
      );
    },
    [ClefOp.WORKTREE_LIST]: (reqId, payload) => {
      const body = fromBinary(WorktreeListRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          WorktreeListResponseSchema,
          create(WorktreeListResponseSchema, {
            projectId: body.projectId,
            worktrees: [
              {
                id: "main",
                projectId: body.projectId,
                path: "/repo/solir-core",
                branch: "main",
                headSha: "111aaaa",
                isMain: true,
                dirty: false,
              },
            ],
          })
        )
      );
    },
    [ClefOp.WORKTREE_CREATE]: (reqId, payload) => {
      const body = fromBinary(WorktreeCreateRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          WorktreeCreateResponseSchema,
          create(WorktreeCreateResponseSchema, {
            worktree: {
              id: body.name,
              projectId: body.projectId,
              path: `/sandbox/worktrees/${body.projectId}/${body.name}`,
              branch: body.branch || `solir/${body.name}`,
              headSha: "222bbbb",
              isMain: false,
              dirty: false,
            },
          })
        )
      );
    },
    [ClefOp.PROJECT_DIFF]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: "proj-core",
            files: [
              {
                path: "src/index.ts",
                added: 2,
                deleted: 1,
                patch:
                  "@@ -1,3 +1,4 @@\n const a = 1;\n-const b = 2;\n+const b = 3;\n+export { a, b };",
              },
              {
                path: "src/utils.ts",
                added: 1,
                deleted: 0,
                patch: "@@ -1,1 +1,2 @@\n export const ok = true;\n+export const version = 2;",
              },
            ],
          })
        )
      );
    },
    [ClefOp.PROJECT_LIST_FILES]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ListFilesResponseSchema,
          create(ListFilesResponseSchema, {
            files: [
              { path: "src", name: "src", isDir: true, size: BigInt(0), language: "" },
              {
                path: "src/index.ts",
                name: "index.ts",
                isDir: false,
                size: BigInt(512),
                language: "typescript",
              },
            ],
          })
        )
      );
    },
    [ClefOp.PROJECT_LIST_THREADS]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ListThreadsResponseSchema,
          create(ListThreadsResponseSchema, {
            threads: mockThreads,
          })
        )
      );
    },
    [ClefOp.PROJECT_MEMORY_GET]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ProjectMemoryResponseSchema,
          create(ProjectMemoryResponseSchema, {
            projectId: "proj-core",
            content: persistedMemory,
            revision: memoryRevision,
            updatedAt: "2026-12-11T10:00:00Z",
          })
        )
      );
    },
    [ClefOp.PROJECT_MEMORY_SET]: (reqId, payload) => {
      const body = fromBinary(SetProjectMemoryRequestSchema, payload);
      persistedMemory = body.content;
      memoryRevision = "rev-2";
      replyOk(
        reqId,
        toBinary(
          ProjectMemoryResponseSchema,
          create(ProjectMemoryResponseSchema, {
            projectId: body.projectId,
            content: persistedMemory,
            revision: memoryRevision,
            updatedAt: "2026-12-11T10:05:00Z",
          })
        )
      );
    },
    [ClefOp.PROJECT_ARTIFACTS_LIST]: (reqId) => {
      replyOk(
        reqId,
        toBinary(
          ListProjectArtifactsResponseSchema,
          create(ListProjectArtifactsResponseSchema, {
            projectId: "proj-core",
            artifacts: mockArtifacts,
          })
        )
      );
    },
    [ClefOp.PROJECT_ARTIFACT_READ]: (reqId, payload) => {
      const body = fromBinary(ReadProjectArtifactRequestSchema, payload);
      const art = mockArtifacts.find((artItem) => artItem.path === body.path) ?? mockArtifacts[0];
      replyOk(
        reqId,
        toBinary(
          ReadProjectArtifactResponseSchema,
          create(ReadProjectArtifactResponseSchema, {
            projectId: body.projectId,
            artifact: art,
            content: "# Audit Report\nZero issues found.",
            truncated: false,
          })
        )
      );
    },
    [ClefOp.PROJECT_ARTIFACT_DELETE]: (reqId) => {
      mockArtifacts = [];
      replyOk(
        reqId,
        toBinary(
          ListProjectArtifactsResponseSchema,
          create(ListProjectArtifactsResponseSchema, {
            projectId: "proj-core",
            artifacts: mockArtifacts,
          })
        )
      );
    },
    [ClefOp.PROJECT_READ_FILE]: (reqId, payload) => {
      const body = fromBinary(ReadFileRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          ReadFileResponseSchema,
          create(ReadFileResponseSchema, {
            relPath: body.relPath,
            content: `export const sourcePath = "${body.relPath}";\nexport const ready = true;`,
            revision: "rev-1",
          })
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
    storage: { getString: () => null, setString() {}, remove() {} },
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
          signatureHex: "22".repeat(64),
          actor: "test",
        };
      },
    },
    desktop: {},
  };

  const capabilities: Capabilities = {
    supportsNativeLiquidGlass: true,
    supportsLocalPty: true,
    supportsFilePicker: true,
    supportsP2PDirect: true,
    supportsSystemKeychain: true,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  };

  const graph = createObjectGraph({ native, capabilities });
  const setMockThreads = (next: typeof mockThreads) => {
    mockThreads = next;
  };
  return { graph, sentPrompts, emit, setMockThreads };
}

describe("ADE v1 Workspace UI (Codex Single-Rail, Split-to-Full Workbench, Rich Diff, Shortcuts)", () => {
  it("renders unified sidebar tree without mode toggle, single-rail Codex destinations, and morphs into Review rail-drawer", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    expect(view.queryByTestId("solir-mode-chat")).toBeNull();
    expect(view.queryByTestId("solir-mode-code")).toBeNull();
    expect(view.getByTestId("solir-code-mode-tree")).toBeTruthy();
    expect(view.getByTestId("solir-project-tree-proj-core")).toBeTruthy();
    expect(view.getByTestId("solir-session-approval-sess-1")).toBeTruthy();
    expect(view.getByTestId("solir-worktree-chip-proj-core")).toBeTruthy();
    expect(view.getByTestId("solir-dest-automation")).toBeTruthy();
    expect(view.getByTestId("solir-dest-market")).toBeTruthy();
    expect(view.container.textContent).toContain("Quick brainstorm");

    fireEvent.click(view.getByTestId("solir-dest-automation"));
    await waitFor(() => {
      expect(graph.getState().activeTab).toBe("automation");
      expect(graph.getState().activeDestination).toBe("automation");
    });

    fireEvent.click(view.getByTestId("solir-dest-review"));
    await waitFor(() => {
      expect(view.getByTestId("solir-review-rail-drawer")).toBeTruthy();
      expect(view.getByTestId("solir-review-icon-rail")).toBeTruthy();
      expect(view.container.textContent).toContain("Allow npm registry egress");
      expect(view.container.textContent).toContain("src/index.ts");
    });

    cleanup();
    graph.dispose();
  });

  it("expands split workbench to full mode, restores split, promotes preview tabs, and renders FullModeCompactComposer", async () => {
    const { graph, sentPrompts } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: "diff:src/index.ts",
        kind: "diff",
        title: "src/index.ts",
        targetId: "src/index.ts",
        order: 0,
        isPreview: true,
        openerTabId: "workspace-chat",
      },
      activate: true,
      layoutMode: "split",
    });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    fireEvent.click(view.getByTestId("solir-workbench-expand-btn"));
    await waitFor(() => {
      expect(view.getByTestId("solir-full-workbench")).toBeTruthy();
      expect(graph.getState().workspaceLayoutMode).toBe("full");
    });

    expect(view.queryByTestId("solir-workspace-tab-workspace-chat")).toBeNull();
    const previewTab = view.getByTestId("solir-workspace-tab-diff:src/index.ts");
    expect(previewTab.getAttribute("data-preview")).toBe("true");

    fireEvent.doubleClick(previewTab);
    await waitFor(() => {
      expect(previewTab.getAttribute("data-preview")).toBe("false");
    });

    const compact = view.getByTestId("solir-full-compact-composer");
    expect(compact.getAttribute("data-collapsed")).toBe("false");
    const input = view.getByPlaceholderText("Send a follow-up while inspecting this tab…");
    fireEvent.change(input, { target: { value: "Explain this patch" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await waitFor(() => {
      expect(sentPrompts.some((p) => p.includes("Explain this patch"))).toBe(true);
    });

    fireEvent.click(view.getByLabelText("Collapse compact composer"));
    await waitFor(() => {
      expect(view.getByTestId("solir-full-compact-composer").getAttribute("data-collapsed")).toBe(
        "true"
      );
    });

    fireEvent.click(view.getByTestId("solir-workbench-restore-split-btn"));
    await waitFor(() => {
      expect(graph.getState().workspaceLayoutMode).toBe("split");
      expect(view.queryByTestId("solir-full-workbench")).toBeNull();
    });

    fireEvent.click(view.getByTestId("solir-workspace-add-tab-btn"));
    await waitFor(() => {
      expect(view.getByTestId("solir-workbench-newtab")).toBeTruthy();
      expect(view.getByTestId("solir-newtab-open-terminal")).toBeTruthy();
      expect(view.getByTestId("solir-newtab-open-files")).toBeTruthy();
      expect(view.getByTestId("solir-newtab-open-browser")).toBeTruthy();
    });

    cleanup();
    graph.dispose();
  });

  it("renders RichDiffView unified hunks and lets file chips and All override focusPath", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({
      kind: "project.refreshDiff",
      projectId: "proj-core",
    });
    const view = render(
      <StaveProvider graph={graph}>
        <RichDiffView focusPath="src/index.ts" />
      </StaveProvider>
    );
    expect(view.getByTestId("solir-rich-diff-view")).toBeTruthy();
    expect(view.getByTestId("solir-diff-card-src/index.ts")).toBeTruthy();
    expect(view.queryByTestId("solir-diff-card-src/utils.ts")).toBeNull();
    expect(view.container.querySelectorAll('[data-diff-line="hunk"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-diff-line="add"]').length).toBe(2);
    expect(view.container.querySelectorAll('[data-diff-line="del"]').length).toBe(1);

    fireEvent.click(view.getByText("src/utils.ts"));
    await waitFor(() => {
      expect(view.getByTestId("solir-diff-card-src/utils.ts")).toBeTruthy();
      expect(view.queryByTestId("solir-diff-card-src/index.ts")).toBeNull();
    });

    fireEvent.click(view.getByText("All"));
    await waitFor(() => {
      expect(view.getByTestId("solir-diff-card-src/index.ts")).toBeTruthy();
      expect(view.getByTestId("solir-diff-card-src/utils.ts")).toBeTruthy();
    });

    cleanup();
    graph.dispose();
  });

  it("opens clickable code viewer in Files tab and syncs split-mode WorkspaceTabStrip with threads and sidechat", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-files", kind: "files", title: "Files", order: 0 },
      activate: true,
      layoutMode: "split",
    });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    const fileRow = view.getByTestId("solir-file-row-src/index.ts");
    fireEvent.click(fileRow);
    await waitFor(() => {
      const code = view.getByTestId("solir-code-viewer-content");
      expect(code.textContent).toContain('export const sourcePath = "src/index.ts"');
    });

    const topNavButtons = view.container.querySelectorAll("header button");
    const duplicateAutomationBtn = Array.from(topNavButtons).find((btn) =>
      btn.textContent?.includes("Automation")
    );
    expect(duplicateAutomationBtn).toBeUndefined();

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-threads", kind: "threads", title: "Threads", order: 1 },
      activate: true,
    });
    await waitFor(() => {
      expect(graph.getState().workbenchTab).toBe("threads");
      expect(view.container.textContent).toContain("Audit sandbox paths");
    });

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-sidechat", kind: "sidechat", title: "Side Chat", order: 2 },
      activate: true,
    });
    await waitFor(() => {
      expect(graph.getState().workbenchTab).toBe("sidechat");
      expect(graph.getState().sideChatOpen).toBe(true);
      expect(view.getByLabelText("Side Chat input")).toBeTruthy();
    });

    cleanup();
    graph.dispose();
  });

  it("matches all global ADE keyboard shortcuts accurately", () => {
    const { graph } = makeAdeUiTestGraph();
    const st = graph.getState();

    expect(
      matchAdeShortcut(
        { key: "k", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        st
      )
    ).toEqual({ kind: "ui.setSpotlight", open: true });

    expect(
      matchAdeShortcut(
        { key: "b", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        st
      )
    ).toEqual({ kind: "ui.toggleSidebar" });

    expect(
      matchAdeShortcut(
        { key: "B", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false },
        st
      )
    ).toEqual({ kind: "workspace.cycleLayoutMode" });

    expect(
      matchAdeShortcut(
        { key: "T", metaKey: true, ctrlKey: false, shiftKey: true, altKey: false },
        st
      )
    ).toEqual({ kind: "workspaceTab.undoClose" });

    expect(
      matchAdeShortcut(
        { key: "j", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false },
        st
      )
    ).toEqual({ kind: "ui.setWorkbenchTab", tab: "terminal" });

    expect(
      matchAdeShortcut(
        { key: "s", metaKey: true, ctrlKey: false, shiftKey: false, altKey: true },
        st
      )
    ).toEqual({ kind: "ui.toggleSideChat" });

    expect(
      matchAdeShortcut(
        { key: "1", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        st
      )
    ).toEqual({ kind: "ade.setMode", mode: "chat" });

    expect(
      matchAdeShortcut(
        { key: "2", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        st
      )
    ).toEqual({ kind: "ade.setMode", mode: "code" });

    expect(
      matchAdeShortcut(
        {
          key: "{",
          code: "BracketLeft",
          metaKey: true,
          ctrlKey: false,
          shiftKey: true,
          altKey: false,
        },
        st
      )
    ).toEqual({ kind: "workspaceTab.cycleFocus", direction: "prev" });

    graph.dispose();
  });

  it("renders instant thinking indicator after chat.send and clears pending row once streaming assistant block arrives", async () => {
    const { graph, emit } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const replayPayload = toBinary(
      ReplayCompletePayloadSchema,
      create(ReplayCompletePayloadSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        lastSeq: 0n,
        replayedCount: 0,
      })
    );
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 0n,
        op: SyncDeltaOp.REPLAY_COMPLETE,
        payload: replayPayload,
      })
    );
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    await graph.dispatcher.dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "Analyze LoopForge",
      cli: "claude",
      idempotencyKey: "k-think-1",
    });

    await waitFor(() => {
      expect(view.getByTestId("solir-chat-thinking-indicator")).toBeTruthy();
    });

    const startedPayload = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "blk-a-think-1",
        sessionId: "sess-1",
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        toolId: "claude",
        streaming: true,
      })
    );
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 1n,
        seq: 1n,
        op: SyncDeltaOp.ITEM_STARTED,
        sessionId: "sess-1",
        payload: startedPayload,
      })
    );

    await waitFor(() => {
      expect(view.queryByTestId("solir-chat-thinking-indicator")).toBeNull();
      expect(view.container.querySelector('[data-block-id="blk-a-think-1"]')).toBeTruthy();
    });

    cleanup();
    graph.dispose();
  });

  it("switches between Threads, Memory, and Artifacts in Tasks Overview and persists updates", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    const overviewButtons = await view.findAllByRole("button", { name: /Tasks Overview/i });
    fireEvent.click(overviewButtons[0]!);

    const memoryTab = await view.findByRole("tab", { name: /^Memory$/i });
    fireEvent.click(memoryTab);

    const editor = (await view.findByTestId("solir-project-memory-editor")) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(editor.value).toContain("Shared Conventions");
    });

    fireEvent.change(editor, {
      target: { value: "# Updated Conventions\nAlways test with race." },
    });
    const saveBtn = await view.findByRole("button", { name: /Save Memory/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(graph.getState().projectMemoryByProjectId["proj-core"]?.revision).toBe("rev-2");
    });

    const artifactsTab = await view.findByRole("tab", { name: /Artifacts/i });
    fireEvent.click(artifactsTab);

    const previewBtn = await view.findByRole("button", { name: /Preview/i });
    fireEvent.click(previewBtn);

    const previewCard = await view.findByTestId("solir-artifact-preview-card");
    await waitFor(() => {
      expect(previewCard.textContent).toContain("Zero issues found.");
    });

    cleanup();
    graph.dispose();
  });

  it("bubbles child thread approvals to sidebar project header and renders Failed/Needs Approval/Review controls", async () => {
    const { graph, emit, setMockThreads } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    setMockThreads([
      {
        id: "sess-th-fail",
        title: "Build migration",
        status: "failed",
        branch: "solir/fail",
        added: 4,
        deleted: 1,
      },
      {
        id: "sess-th-ap",
        title: "Fetch schema registry",
        status: "running",
        branch: "solir/ap",
        added: 2,
        deleted: 0,
      },
    ]);
    const snapPayload = toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        projects: [
          {
            id: "proj-core",
            name: "solir-core",
            dir: "/repo/solir-core",
            dirs: ["/repo/solir-core"],
            branch: "main",
            coordinatorTool: "claude",
            isGitRepo: true,
            archived: false,
          },
        ],
        sessions: [
          {
            id: "sess-main",
            title: "Main Chat",
            projectId: "proj-core",
            toolId: "claude",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:00:00Z",
          },
          {
            id: "sess-th-fail",
            title: "Build migration",
            projectId: "proj-core",
            parentSessionId: "sess-main",
            worktreeMode: "worktree",
            branch: "solir/fail",
            toolId: "claude",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:01:00Z",
          },
          {
            id: "sess-th-ap",
            title: "Fetch schema registry",
            projectId: "proj-core",
            parentSessionId: "sess-main",
            worktreeMode: "worktree",
            branch: "solir/ap",
            toolId: "claude",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:02:00Z",
          },
        ],
        approvals: [
          {
            approvalId: "ap-th-1",
            runId: "run-th-ap",
            sessionId: "sess-th-ap",
            projectId: "proj-core",
            title: "Allow schema registry lookup",
            action: "CONNECT schema.example.com:443",
            impactScope: "network",
            channel: "proxy",
            status: 1,
            riskLevel: 1,
            createdAt: "2026-12-11T10:02:05Z",
          },
        ],
      })
    );
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_SNAPSHOT, SyncSnapshotSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 2n,
        seq: 0n,
        payload: snapPayload,
      })
    );
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-session-approval-sess-main")).toBeTruthy();

    const overviewButtons = await view.findAllByRole("button", { name: /Tasks Overview/i });
    fireEvent.click(overviewButtons[0]!);

    const threadsTab = await view.findByRole("tab", { name: /^Threads/i });
    fireEvent.click(threadsTab);

    await waitFor(() => {
      expect(view.container.textContent).toContain("Failed");
      expect(view.container.textContent).toContain("Needs Approval");
    });

    const reviewBtn = await view.findByRole("button", { name: /^Review$/i });
    fireEvent.click(reviewBtn);
    await waitFor(() => {
      expect(graph.getState().activeApprovalModalId).toBe("ap-th-1");
    });

    cleanup();
    graph.dispose();
  });

  it("renders Kanban columns by default, opens the detail drawer with prev/next navigation, and supports grouped list + filtering", async () => {
    const { graph, emit, setMockThreads } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    setMockThreads([
      {
        id: "sess-th-fail",
        title: "Fix flaky auth",
        status: "failed",
        branch: "solir/fix-auth",
        added: 0,
        deleted: 0,
      },
      {
        id: "sess-th-run",
        title: "Index search service",
        status: "running",
        branch: "solir/index",
        added: 0,
        deleted: 0,
      },
      {
        id: "sess-th-review",
        title: "Refactor router",
        status: "done",
        branch: "solir/router",
        added: 18,
        deleted: 4,
      },
      {
        id: "sess-th-done",
        title: "Audit repo structure",
        status: "done",
        branch: "",
        added: 0,
        deleted: 0,
      },
    ]);
    const snapPayload = toBinary(
      BootstrapResponseSchema,
      create(BootstrapResponseSchema, {
        projects: [
          {
            id: "proj-core",
            name: "solir-core",
            dir: "/repo/solir-core",
            dirs: ["/repo/solir-core"],
            branch: "main",
            coordinatorTool: "claude",
            isGitRepo: true,
            archived: false,
          },
        ],
        sessions: [
          {
            id: "sess-main",
            title: "Main Chat",
            projectId: "proj-core",
            toolId: "claude",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:00:00Z",
          },
          {
            id: "sess-th-fail",
            title: "Fix flaky auth",
            projectId: "proj-core",
            parentSessionId: "sess-main",
            worktreeMode: "worktree",
            branch: "solir/fix-auth",
            toolId: "codex",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:04:00Z",
          },
          {
            id: "sess-th-run",
            title: "Index search service",
            projectId: "proj-core",
            parentSessionId: "sess-main",
            worktreeMode: "worktree",
            branch: "solir/index",
            toolId: "agy",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:03:00Z",
          },
          {
            id: "sess-th-review",
            title: "Refactor router",
            projectId: "proj-core",
            parentSessionId: "sess-main",
            worktreeMode: "worktree",
            branch: "solir/router",
            toolId: "claude",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:02:00Z",
          },
          {
            id: "sess-th-done",
            title: "Audit repo structure",
            projectId: "proj-core",
            parentSessionId: "sess-main",
            worktreeMode: "direct",
            toolId: "agy",
            pendingApproval: false,
            updatedAt: "2026-12-11T10:01:00Z",
          },
        ],
      })
    );
    emit(
      encodeProtoFrame(FRAME_KIND.SYNC_SNAPSHOT, SyncSnapshotSchema, {
        topic: SyncTopic.SESSIONS,
        epoch: 2n,
        seq: 0n,
        payload: snapPayload,
      })
    );
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    const overviewButtons = await view.findAllByRole("button", { name: /Tasks Overview/i });
    fireEvent.click(overviewButtons[0]!);

    const threadsTab = await view.findByRole("tab", { name: /^Threads/i });
    fireEvent.click(threadsTab);

    const board = await view.findByTestId("solir-tasks-kanban-board");
    expect(board).toBeTruthy();

    await waitFor(() => {
      expect(view.getByTestId("solir-kanban-col-attention").textContent).toContain(
        "Fix flaky auth"
      );
      expect(view.getByTestId("solir-kanban-col-running").textContent).toContain(
        "Index search service"
      );
      expect(view.getByTestId("solir-kanban-col-review").textContent).toContain("Refactor router");
      expect(view.getByTestId("solir-kanban-col-done").textContent).toContain(
        "Audit repo structure"
      );
      expect(view.getByTestId("solir-kanban-col-done").textContent).toContain("Direct");
    });

    const directCard = view.getByTestId("solir-kanban-card-sess-th-done");
    fireEvent.click(directCard.querySelector("button")!);
    const directDrawer = await view.findByTestId("solir-thread-detail-drawer");
    fireEvent.click(within(directDrawer).getByRole("button", { name: "Worktree & Diff" }));
    expect(directDrawer.textContent).toContain("Runs directly in the project directory");
    fireEvent.click(within(directDrawer).getByRole("button", { name: "Overview" }));

    const failCard = view.getByTestId("solir-kanban-card-sess-th-fail");
    fireEvent.click(failCard.querySelector("button")!);

    const drawer = await view.findByTestId("solir-thread-detail-drawer");
    expect(drawer.textContent).toContain("Fix flaky auth");
    expect(drawer.textContent).toContain("Open in Tab");

    fireEvent.click(view.getByRole("button", { name: "Worktree & Diff" }));
    expect(drawer.textContent).toContain("solir/fix-auth");

    fireEvent.click(view.getByRole("button", { name: "Next thread" }));
    expect(drawer.textContent).toContain("Index search service");

    fireEvent.click(view.getByRole("button", { name: "Previous thread" }));
    expect(drawer.textContent).toContain("Fix flaky auth");

    fireEvent.click(view.getByRole("button", { name: "Close detail drawer" }));
    expect(view.queryByTestId("solir-thread-detail-drawer")).toBeNull();

    fireEvent.click(view.getByRole("button", { name: "Grouped List" }));
    expect(await view.findByTestId("solir-tasks-grouped-list")).toBeTruthy();
    expect(view.getByTestId("solir-grouped-row-sess-th-review")).toBeTruthy();

    const searchInput = view.getByPlaceholderText("Search thread title, branch, or CLI...");
    fireEvent.change(searchInput, { target: { value: "router" } });
    expect(view.queryByTestId("solir-grouped-row-sess-th-fail")).toBeNull();
    expect(view.getByTestId("solir-grouped-row-sess-th-review")).toBeTruthy();

    fireEvent.change(searchInput, { target: { value: "" } });
    fireEvent.click(view.getByTestId("solir-filter-chip-review"));
    expect(view.queryByTestId("solir-grouped-row-sess-th-fail")).toBeNull();
    expect(view.getByTestId("solir-grouped-row-sess-th-review")).toBeTruthy();

    cleanup();
    graph.dispose();
  });
});
