import { ProjectDecisionAction } from "../components/ProjectDecisionAction";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import {
  BootstrapResponseSchema,
  CoordinationSettingsResponseSchema,
  ProjectConfigResponseSchema,
  SendPromptRequestSchema,
  SessionSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ListFilesRequestSchema,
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
import { createObjectGraph, selectedFile } from "@solir/stave";
import { groupSidebar } from "../lib/sidebarGroups";
import { partitionProjectSessionsForUi } from "../lib/projectSessions";
import { SolirWorkspace, StaveProvider } from "../index";
import { RichDiffView } from "../components/workbench/RichDiffView";
import { parseUnifiedPatch } from "../primitives/diffPatch";
import { matchAdeShortcut } from "../lib/adeShortcuts";

afterEach(cleanup);

function readSubmission(payload: Uint8Array) {
  return fromBinary(SendPromptRequestSchema, payload);
}

function makeAdeUiTestGraph(
  pinned = false,
  prefs = new Map<string, string>(),
  pendingApproval = true,
  { threadCount = 0, extraFiles = 0 } = {}
) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const sentPrompts: string[] = [];
  const sends: ReturnType<typeof readSubmission>[] = [];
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
            projects: [
              {
                id: "proj-core",
                name: "solir-core",
                dir: "/repo/solir-core",
                dirs: ["/repo/solir-core"],
                branch: "main",
                coordinatorTool: "claude",
                mainSessionId: "sess-1",
                isGitRepo: true,
                archived: false,
              },
            ],
            sessions: [
              ...Array.from({ length: threadCount }, (_, index) => ({
                id: "child-" + index,
                title: "Branch " + index,
                projectId: "proj-core",
                toolId: "codex",
                pendingApproval: index === 7,
                updatedAt: "2026-12-10T18:4" + (9 - index) + ":00Z",
              })),
              {
                id: "sess-1",
                title: "Fix worktree isolation",
                pinned,
                projectId: "proj-core",
                toolId: "claude",
                pendingApproval,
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
            ].filter(() => pendingApproval),
          })
        )
      );
    },
    [ClefOp.COORDINATION_SETTINGS]: (reqId) => {
      const limits = { suggestions: 4, starts: 2, concurrency: 6, waves: 5, repairs: 2 };
      const settings = create(CoordinationSettingsResponseSchema, {
        projectId: "proj-core",
        revision: "project-policy",
        inheritedManual: false,
        inherited: limits,
        effective: limits,
        ceiling: limits,
      });
      replyOk(reqId, toBinary(CoordinationSettingsResponseSchema, settings));
    },
    [ClefOp.PROJECT_CONFIG_GET]: (reqId) => {
      const config = create(ProjectConfigResponseSchema, { projectId: "proj-core", found: false });
      replyOk(reqId, toBinary(ProjectConfigResponseSchema, config));
    },
    [ClefOp.SESSION_SEND]: (reqId, payload) => {
      const submission = readSubmission(payload);
      sends.push(submission);
      sentPrompts.push(submission.prompt);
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
              ...Array.from({ length: extraFiles }, (_, i) => ({
                path: "src/module-" + i + ".ts",
                added: 1,
                deleted: 0,
                patch: "@@ -0,0 +1 @@\n+export const flag = true;",
              })),
            ],
          })
        )
      );
    },
    [ClefOp.PROJECT_LIST_FILES]: (reqId, payload) => {
      const search = fromBinary(ListFilesRequestSchema, payload).contentQuery;
      if (search) {
        const hits = [
          {
            path: "src/index.ts",
            line: 2,
            before: "export const ",
            match: "ready",
            after: " = true;",
          },
          {
            path: "guide/index.md",
            line: 2,
            before: "export const ",
            match: "ready",
            after: " = true;",
          },
        ];
        const matches = hits.filter(
          (hit) => hit.match === search.query && hit.path.endsWith(search.fileMask.slice(1))
        );
        return replyOk(
          reqId,
          toBinary(
            ListFilesResponseSchema,
            create(ListFilesResponseSchema, {
              scoped: true,
              contentResults: { matches },
            })
          )
        );
      }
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
    storage: {
      getString: (key) => prefs.get(key) ?? null,
      setString(key, value) {
        prefs.set(key, value);
      },
      remove(key) {
        prefs.delete(key);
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
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    graph.dispose();
  };
  onTestFinished(release);
  const setMockThreads = (next: typeof mockThreads) => {
    mockThreads = next;
  };
  return { graph, sentPrompts, sends, emit, setMockThreads, release };
}

function startLiveUpdates(emit: (bytes: Uint8Array) => void) {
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
}

async function expectIndexSource(view: ReturnType<typeof render>) {
  await act(async () => {
    await import("../primitives/CodeMirrorEditor");
  });
  await waitFor(() => {
    const code = view.getByTestId("solir-code-viewer-content");
    expect(code.textContent).toContain('export const sourcePath = "src/index.ts"');
  });
}

async function openTasksOverview(view: ReturnType<typeof render>) {
  const projects = within(await view.findByTestId("solir-code-mode-tree"));
  fireEvent.click(projects.getByRole("button", { name: "Tasks Overview" }));
  return within(view.getByRole("main"));
}

describe("ADE v1 Workspace UI (Codex Single-Rail, Split-to-Full Workbench, Rich Diff, Shortcuts)", () => {
  it("highlights only the selected route and moves keyboard focus without switching sessions", async () => {
    const { graph } = makeAdeUiTestGraph(true);
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const tree = view.getByTestId("solir-code-mode-tree");
    const pinned = tree.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="pinned"][data-session-id="sess-1"]'
    );
    const project = tree.querySelector<HTMLButtonElement>(
      '[data-sidebar-row="project"][data-session-id="sess-1"]'
    );
    if (!pinned || !project) throw new Error("Missing sidebar route");
    const selected = () => [...tree.querySelectorAll("[data-sidebar-row][aria-current=true]")];
    fireEvent.click(pinned);
    await waitFor(() => expect(selected()).toEqual([pinned]));
    fireEvent.keyDown(pinned, { key: "ArrowDown" });
    expect(document.activeElement).toBe(project);
    expect(selected()).toEqual([pinned]);
    fireEvent.click(project);
    await waitFor(() => expect(selected()).toEqual([project]));
    expect(view.getByTestId("solir-session-heading").textContent).toBe("solir-core");
    const toggle = view.getByTestId("project-overview-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() => expect(graph.getState().summaryOpen).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() => expect(graph.getState().summaryOpen).toBe(true));
    expect(graph.getState().projectThreads.pane).toBe("threads");
    expect(view.queryByTestId("solir-project-tab-bar")).toBeNull();
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    const tabs = within(view.getByTestId("solir-project-tab-bar"));
    fireEvent.click(toggle);
    await waitFor(() => expect(graph.getState().summaryOpen).toBe(false));
    fireEvent.click(tabs.getByRole("button", { name: "Coordinator" }));
    await waitFor(() => expect(graph.getState().summaryOpen).toBe(true));
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    const restoredTree = view.getByTestId("solir-code-mode-tree");
    expect(view.queryByTestId("solir-project-tab-bar")).toBeNull();
    restoredTree.scrollTop = 116;
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "composer.seedDraft", text: "working" });
    });
    expect(restoredTree.scrollTop).toBe(116);
    expect(graph.getState().activeSessionId).toBe("sess-1");
    fireEvent.click(view.getByTestId("project-settings"));
    await waitFor(() => expect(graph.getState().settingsSection).toBe("projects"));
    expect(graph.getState().activeTab).toBe("settings");
    await act(() => graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" }));
    expect(graph.getState().composerDraft).toBe("working");
    expect(graph.getState().summaryOpen).toBe(true);
  });

  it("leaves project search on click and keeps the selected thread under the pointer until exit", async () => {
    const { graph, emit } = makeAdeUiTestGraph(false, new Map(), false, { threadCount: 3 });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    startLiveUpdates(emit);
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const tree = view.getByTestId("solir-code-mode-tree");
    fireEvent.click(view.getByRole("button", { name: "Search" }));
    const field = view.getByLabelText("Search chats and projects");
    fireEvent.change(field, { target: { value: "solir-core" } });
    expect(view.queryByTestId("solir-project-tab-bar")).toBeNull();
    const project = tree.querySelector('button[data-sidebar-row="project"]');
    if (!project) throw new Error("Project missing");
    fireEvent.click(project);
    await waitFor(() => expect(graph.getState().searchQuery).toBe(""));
    expect(graph.getState().activeSessionId).toBe("sess-1");
    const rows = () =>
      Array.from(tree.querySelectorAll<HTMLButtonElement>('[data-session-id^="child-"]'));
    const target = rows()[1];
    if (!target) throw new Error("Thread missing");
    fireEvent.pointerOver(target);
    const sessionId = "child-2";
    const payload = toBinary(
      SessionSchema,
      create(SessionSchema, {
        id: sessionId,
        title: "Ready",
        projectId: "proj-core",
        toolId: "codex",
        updatedAt: "2026-12-11T14:00:00Z",
      })
    );
    await act(async () =>
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.SESSIONS,
          op: SyncDeltaOp.SESSION_UPDATED,
          sessionId,
          epoch: 1n,
          seq: 1n,
          payload,
        })
      )
    );
    expect(rows()[2]?.textContent).toContain("Ready");
    expect(rows()[1]).toBe(target);
    fireEvent.click(target);
    await waitFor(() => expect(graph.getState().activeSessionId).toBe("child-1"));
    fireEvent.pointerOut(target);
    expect(rows()[0]?.dataset.sessionId).toBe("child-2");
  });

  it("resumes the selected draft and ignores a replacement with the same length", async () => {
    const { graph } = makeAdeUiTestGraph(false, new Map(), false, { threadCount: 2 });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "child-0" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const editor = () => view.container.querySelector<HTMLTextAreaElement>("#solir-composer-input");
    const input = editor();
    if (!input) throw new Error("Composer missing");
    fireEvent.change(input, { target: { value: "hello world" } });
    input.setSelectionRange(1, 4, "backward");
    fireEvent.blur(input);
    const key = graph.getState().sessionViewKey;
    const select = async (sessionId: string) =>
      act(async () => {
        await dispatch({ kind: "session.select", sessionId });
      });
    await select("child-1");
    expect(editor()?.value).toBe("");
    await select("child-0");
    expect(editor()?.value).toBe("hello world");
    expect(editor()?.selectionStart).toBe(1);
    expect(editor()?.selectionEnd).toBe(4);
    expect(editor()?.selectionDirection).toBe("backward");
    await select("child-1");
    await act(async () => {
      await dispatch({ kind: "composer.edit", viewKey: key, text: "other words" });
    });
    await select("child-0");
    expect(editor()?.value).toBe("other words");
    expect(editor()?.selectionStart).not.toBe(1);
  });

  it("keeps active and waiting threads visible and searches beyond the recent five", async () => {
    const { graph } = makeAdeUiTestGraph(false, new Map(), false, { threadCount: 8 });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const tree = view.getByTestId("solir-code-mode-tree");
    const child = (n: number) =>
      tree.querySelector<HTMLButtonElement>(`[data-session-id="child-${n}"]`);
    expect(child(6)).toBeNull();
    expect(child(7)).toBeTruthy();
    fireEvent.click(within(tree).getByRole("button", { name: "Show 2 more" }));
    fireEvent.click(within(tree).getByText("Branch 5"));
    await waitFor(() => expect(graph.getState().activeSessionId).toBe("child-5"));
    fireEvent.click(within(tree).getByRole("button", { name: "Show less" }));
    expect(child(5)?.getAttribute("aria-current")).toBe("true");
    expect(child(6)).toBeNull();
    const search = () => view.getByRole("button", { name: "Search" });
    fireEvent.click(search());
    const input = view.getByLabelText("Search chats and projects");
    fireEvent.change(input, { target: { value: "Branch 6" } });
    await waitFor(() => expect(child(6)).toBeTruthy());
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(document.activeElement).toBe(child(6));
    expect(graph.getState().activeSessionId).toBe("child-5");
    input.focus();
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(search()));
    expect(child(6)).toBeNull();
  });

  it("dismisses search before dismissing the navigation drawer", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "ui.setMobileDrawer", open: true });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const drawer = within(view.getByRole("dialog", { name: "Solir Navigation Sidebar" }));
    fireEvent.click(drawer.getByRole("button", { name: "Search" }));
    const field = drawer.getByLabelText("Search chats and projects");
    fireEvent.change(field, { target: { value: "brainstorm" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(graph.getState().mobileDrawerOpen).toBe(true);
    expect(graph.getState().searchQuery).toBe("");
    const button = drawer.getByRole("button", { name: "Search" });
    expect(document.activeElement).toBe(button);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(graph.getState().mobileDrawerOpen).toBe(false);
  });

  it("matches a thread branch, a parent project or a remote session without crossing clusters", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const source = graph.getState().sessions.find((session) => session.id === "sess-1");
    const project = graph.getState().projects[0];
    if (!source || !project) throw new Error("Missing project session");
    const local = {
      ...source,
      id: "feature",
      title: "Apply changes",
      parentSessionId: source.id,
      branch: "product/focus",
    };
    const pinned = { ...source, projectId: undefined, pinned: true };
    const standalone = groupSidebar({ sessions: [pinned], projects: [], env: "local", query: "" });
    expect(standalone.pinned).toEqual([pinned]);
    expect(standalone.recent).toEqual([]);
    const remote = {
      ...source,
      id: "remote",
      executionEnv: "remote" as const,
      clusterId: "a",
      projectId: undefined,
      pinned: true,
      title: "Remote pilot",
    };
    const sessions = [source, local, remote, { ...remote, clusterId: "b", id: "other" }];
    const groups = groupSidebar({
      sessions,
      projects: [project],
      env: "all",
      query: "focus",
      clusterId: "a",
    });
    expect(groups.local).toHaveLength(1);
    expect(
      partitionProjectSessionsForUi(project, groups.local[0]?.sessions ?? [], "focus").threads
    ).toEqual([local]);
    expect(partitionProjectSessionsForUi(project, [source, local], "solir-core").threads).toEqual([
      local,
    ]);
    const remoteOnly = groupSidebar({
      sessions,
      projects: [project],
      env: "remote",
      query: "pilot",
      clusterId: "a",
    });
    expect(remoteOnly.pinned).toEqual([remote]);
    expect(remoteOnly.remoteChats).toEqual([remote]);
    expect(remoteOnly.local).toEqual([]);
  });

  it("keeps the reading position while another session starts streaming", async () => {
    const { graph, emit } = makeAdeUiTestGraph();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    startLiveUpdates(emit);
    await dispatch({ kind: "session.select", sessionId: "sess-1" });
    await dispatch({
      kind: "chat.send",
      sessionId: "sess-1",
      prompt: "Check source",
      cli: "claude",
      idempotencyKey: "visible-message",
    });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const tree = view.getByTestId("solir-code-mode-tree");
    const viewport = view.container.querySelector<HTMLElement>(
      ".solir-chat-stage .overflow-y-auto"
    );
    if (!viewport) throw new Error("Missing message viewport");
    Object.defineProperties(viewport, {
      scrollHeight: { value: 1250 },
      clientHeight: { value: 325 },
    });
    viewport.scrollTop = 153;
    fireEvent.scroll(viewport);
    tree.scrollTop = 78;
    const sessionId = "sess-2";
    const payload = toBinary(
      StreamBlockSchema,
      create(StreamBlockSchema, {
        id: "background",
        sessionId,
        role: PbStreamBlockRole.ASSISTANT,
        kind: PbStreamBlockKind.TEXT,
        streaming: true,
      })
    );
    await act(async () => {
      emit(
        encodeProtoFrame(FRAME_KIND.SYNC_DELTA, SyncDeltaSchema, {
          topic: SyncTopic.SESSIONS,
          op: SyncDeltaOp.ITEM_STARTED,
          sessionId,
          epoch: 1n,
          seq: 1n,
          payload,
        })
      );
    });
    expect(graph.getState().streamingBySession[sessionId]).toBe(true);
    expect(graph.getState().activeSessionId).toBe("sess-1");
    expect(view.getByTestId("solir-code-mode-tree").scrollTop).toBe(78);
    expect(view.container.querySelector(".solir-chat-stage .overflow-y-auto")?.scrollTop).toBe(153);
  });

  it("rereads a clean file after switching sessions and preserves an unsaved edit in memory", async () => {
    const prefs = new Map<string, string>();
    const { graph } = makeAdeUiTestGraph(false, prefs);
    const { dispatch } = graph.dispatcher;
    const other = () => dispatch({ kind: "session.select", sessionId: "sess-2" });
    const active = () => dispatch({ kind: "session.select", sessionId: "sess-1" });
    await dispatch({ kind: "session.bootstrap" });
    await active();
    await dispatch({ kind: "project.readFile", projectId: "proj-core", path: "src/session.ts" });
    const { sessionViewKey: viewKey, activeWorkspaceTabId: tabId } = graph.getState();
    const first = selectedFile(graph.getState());
    expect(first.content).toContain("src/session.ts");
    await other();
    expect(graph.getState().backgroundViews.get(viewKey)?.documents.size).toBe(0);
    await active();
    const second = selectedFile(graph.getState());
    expect(second.content).toBe(first.content);
    expect(second.requestId).not.toBe(first.requestId);
    await dispatch({ kind: "file.edit", viewKey, tabId, content: "unsaved local edits" });
    await other();
    expect(selectedFile(graph.getState()).draft).toBeUndefined();
    await active();
    expect(selectedFile(graph.getState())).toMatchObject({
      requestId: second.requestId,
      draft: "unsaved local edits",
    });
    expect(JSON.stringify([...prefs])).not.toContain("unsaved local edits");
  });

  it("keeps pinned resources with their owner across a restart and unpins in the background", async () => {
    const prefs = new Map<string, string>();
    const { graph, release } = makeAdeUiTestGraph(false, prefs);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "sess-2" });
    const tab = { id: "report", kind: "diff", title: "report.md", order: 0, isPreview: true };
    await dispatch({ kind: "workspaceTab.upsert", tab, activate: true });
    await dispatch({ kind: "workspaceTab.promote", tabId: tab.id });
    expect(Boolean(graph.getState().workspaceTabs[0]?.pinned)).toBe(false);
    await dispatch({ kind: "workspaceTab.setPinned", tabId: tab.id, pinned: true });
    await dispatch({
      kind: "workspaceTab.upsert",
      tab: { ...tab, id: "preview", title: "transient.md" },
      activate: true,
    });
    await dispatch({ kind: "composer.seedDraft", text: "unsent second draft" });
    release();
    expect(JSON.stringify([...prefs])).toContain("unsent second draft");
    const restored = makeAdeUiTestGraph(false, prefs).graph;
    await restored.dispatcher.dispatch({ kind: "session.bootstrap" });
    await restored.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-1" });
    await restored.dispatcher.dispatch({ kind: "composer.seedDraft", text: "one" });
    const view = render(
      <StaveProvider graph={restored}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const favorite = view.getByTestId("solir-favorite-report");
    expect(favorite.getAttribute("data-owner")).toBe("sess-2");
    fireEvent.click(favorite);
    await waitFor(() => expect(restored.getState().activeSessionId).toBe("sess-2"));
    expect(restored.getState().activeWorkspaceTabId).toBe("report");
    expect(restored.getState().workspaceTabs).toHaveLength(1);
    expect(restored.getState().composerDraft).toBe("unsent second draft");
    await act(async () => {
      await restored.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-1" });
    });
    const unpin = view.getByTestId("solir-favorite-report").nextElementSibling;
    if (!unpin) throw new Error("Missing unpin button");
    fireEvent.click(unpin);
    expect(view.queryByTestId("solir-favorite-report")).toBeNull();
    expect(restored.getState().activeSessionId).toBe("sess-1");
    expect(restored.getState().composerDraft).toBe("one");
  });

  it("uses the shared workbench with native composer and browser slots", async () => {
    const { graph } = makeAdeUiTestGraph();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "ui.toggleWorkbench" });
    const slots = new Set<string>();
    const view = render(
      <StaveProvider
        graph={graph}
        registry={{
          registeredIds: new Set(["solir.composer", "solir.browser"]),
          setSlot: (id, rect) => {
            if (rect) slots.add(id);
            if (!rect) slots.delete(id);
          },
        }}
      >
        <SolirWorkspace />
      </StaveProvider>
    );
    expect(slots.has("solir.composer")).toBe(true);
    fireEvent.click(await view.findByRole("button", { name: "More tools and shortcut options" }));
    fireEvent.click(await view.findByRole("button", { name: "Browser" }));
    await waitFor(() => expect(slots.has("solir.browser")).toBe(true));
    expect(graph.getState().workspaceTabs).toHaveLength(1);
    expect(graph.getState().workspaceTabs[0]?.initialUrl).toBeUndefined();
    fireEvent.click(view.getByTestId("solir-workbench-expand-btn"));
    await waitFor(() => expect(view.getByTestId("solir-full-workbench")).toBeTruthy());
    expect(slots.has("solir.composer")).toBe(false);
    expect(slots.has("solir.browser")).toBe(true);
    fireEvent.click(view.getByTestId("solir-workbench-close-full-btn"));
    await waitFor(() => expect(slots.has("solir.browser")).toBe(false));
    expect(slots.has("solir.composer")).toBe(true);
    cleanup();
    expect(slots.size).toBe(0);
  });

  it("resizes both panels and distinguishes automatic collapse from explicit close", async () => {
    const prefs = new Map<string, string>();
    const { graph, release } = makeAdeUiTestGraph(false, prefs);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const left = view.getByTestId("solir-resize-left");
    const right = view.getByTestId("solir-resize-right");
    fireEvent.keyDown(left, { key: "End" });
    expect(graph.getState().sidebarWidth).toBe(520);
    fireEvent.doubleClick(left);
    expect(graph.getState().sidebarWidth).toBe(240);
    fireEvent.keyDown(right, { key: "ArrowLeft" });
    expect(graph.getState().workbenchWidth).toBe(596);
    const resize = async (viewportClass: "compact" | "wide") => {
      await act(async () => {
        await dispatch({ kind: "ui.setViewportClass", viewportClass });
      });
    };
    await resize("compact");
    expect(view.queryByTestId("solir-right-panel")).toBeNull();
    await resize("wide");
    expect(view.getByTestId("solir-right-panel").style.width).toBe("596px");
    await act(async () => {
      await dispatch({ kind: "ui.toggleWorkbench" });
    });
    await resize("compact");
    await resize("wide");
    expect(view.queryByTestId("solir-right-panel")).toBeNull();
    cleanup();
    release();
    const restored = makeAdeUiTestGraph(false, prefs).graph;
    await restored.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(restored.getState().workbenchWidth).toBe(596);
    expect(restored.getState().workbenchOpen).toBe(false);
    expect(restored.getState().workspaceTabs[0]?.kind).toBe("diff");
  });

  it("keeps primary navigation and pending approvals in the sidebar", async () => {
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
    expect(view.queryByTestId("solir-worktree-chip-proj-core")).toBeNull();
    expect(view.getByTestId("project-new-thread-proj-core")).toBeTruthy();
    expect(view.getByTestId("solir-dest-employees")).toBeTruthy();
    expect(view.getByTestId("solir-dest-automation")).toBeTruthy();
    expect(view.getByTestId("solir-dest-market")).toBeTruthy();
    expect(view.container.textContent).toContain("Quick brainstorm");

    const tree = view.getByTestId("solir-code-mode-tree");
    const settings = view.getByTestId("solir-dest-settings");
    const footer = settings.closest("footer");
    expect(footer).toBeTruthy();
    expect(tree.nextElementSibling).toBe(footer);
    expect(tree.closest("[data-sidebar-root]")?.lastElementChild).toBe(footer);
    fireEvent.click(settings);
    await waitFor(() => {
      expect(graph.getState().activeTab).toBe("settings");
      expect(settings.getAttribute("aria-current")).toBe("page");
    });

    fireEvent.click(view.getByTestId("solir-dest-automation"));
    await waitFor(() => {
      expect(graph.getState().activeTab).toBe("automation");
    });

    expect(view.queryByTestId("solir-dest-review")).toBeNull();
    await act(async () => {
      await graph.dispatcher.dispatch({ kind: "session.select", sessionId: "sess-2" });
    });
    expect(view.queryByTestId("solir-inbox-approval-ap-net-1")).toBeNull();
    expect(view.getByTestId("solir-session-approval-sess-1")).toBeTruthy();
  });

  it("opens the project diff from the summary and returns to the same unsent draft", async () => {
    const { graph, sentPrompts } = makeAdeUiTestGraph(false, new Map(), false);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "sess-1" });
    await dispatch({ kind: "composer.seedDraft", text: "Keep this draft" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    const tree = view.getByTestId("solir-code-mode-tree");
    const summary = await view.findByTestId("solir-portal-diff-pill");
    expect(summary.textContent).toContain("View changes (2)");
    fireEvent.click(summary);
    expect(await view.findByTestId("solir-diff-card-src/index.ts")).toBeTruthy();
    expect(view.getByTestId("solir-diff-card-src/utils.ts")).toBeTruthy();
    expect(view.getByTestId("solir-code-mode-tree")).toBe(tree);
    expect(view.queryByTestId("solir-portal-diff-pill")).toBeNull();
    fireEvent.click(view.getByTestId("solir-workbench-close-split-btn"));
    expect(await view.findByTestId("solir-portal-diff-pill")).toBeTruthy();
    expect(graph.getState().composerDraft).toBe("Keep this draft");
    expect(sentPrompts).toEqual([]);
  });

  it("resumes a hidden diff but starts at the top from the changes summary", async () => {
    const { graph } = makeAdeUiTestGraph(false, new Map(), false);
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "session.select", sessionId: "sess-1" });
    const height = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(1300);
    try {
      const view = render(
        <StaveProvider graph={graph}>
          <SolirWorkspace />
        </StaveProvider>
      );
      const viewport = () =>
        view
          .getByTestId("solir-rich-diff-view")
          .querySelector<HTMLDivElement>("[data-radix-scroll-area-viewport]");
      fireEvent.click(await view.findByTestId("solir-portal-diff-pill"));
      const initial = viewport();
      if (!initial) throw new Error("Missing diff scroll area");
      initial.scrollTop = 616;
      fireEvent.scroll(initial);
      fireEvent.click(view.getByTestId("solir-workbench-close-split-btn"));
      await act(async () => {
        await dispatch({ kind: "ui.toggleWorkbench" });
      });
      expect(viewport()?.scrollTop).toBe(616);
      fireEvent.click(view.getByTestId("solir-workbench-close-split-btn"));
      fireEvent.click(await view.findByTestId("solir-portal-diff-pill"));
      expect(viewport()?.scrollTop).toBe(0);
    } finally {
      cleanup();
      height.mockRestore();
    }
  });

  it("expands split workbench to full mode, restores split, promotes preview tabs, and renders FullModeCompactComposer", async () => {
    const { graph, sentPrompts, sends } = makeAdeUiTestGraph();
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
    await waitFor(() =>
      expect(within(compact).getByTestId("session-policy").textContent).toBe("Ask")
    );
    const input = view.getByPlaceholderText("Send a follow-up while inspecting this tab…");
    fireEvent.change(input, { target: { value: "Explain this patch" } });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    await waitFor(() => {
      expect(sentPrompts.some((p) => p.includes("Explain this patch"))).toBe(true);
      expect(sends).toMatchObject([{ workspaceMode: "workspace", coordinationRevision: "" }]);
    });

    const collapse = view.getByLabelText("Collapse compact composer");
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    collapse.focus();
    fireEvent.click(collapse, { detail: 0 });
    await waitFor(() => {
      expect(view.getByTestId("solir-full-compact-composer").getAttribute("data-collapsed")).toBe(
        "true"
      );
    });

    const expand = within(view.getByTestId("solir-full-compact-composer")).getByRole("button");
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(expand);
    fireEvent.click(expand, { detail: 0 });
    await waitFor(() =>
      expect(document.activeElement).toBe(view.getByLabelText("Collapse compact composer"))
    );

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
      expect(view.queryByTestId("solir-newtab-open-browser")).toBeNull();
    });
  });

  it("navigates workbench tabs without losing keyboard focus", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );
    fireEvent.click(view.getByTestId("solir-workspace-add-tab-btn"));
    const list = within(view.getByTestId("solir-workspace-tab-strip")).getByRole("tablist");
    const [first, last] = within(list).getAllByRole("tab");
    if (!first || !last) throw new Error("Missing workbench tabs");
    fireEvent.keyDown(last, { key: "ArrowLeft" });
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(first);
    fireEvent.click(within(list).getByRole("button", { name: "Pin to sidebar" }));
    await waitFor(() => expect(first.getAttribute("data-pinned")).toBe("true"));
    fireEvent.click(within(list).getByRole("button", { name: "Unpin from sidebar" }));
    await waitFor(() => expect(first.getAttribute("data-pinned")).toBe("false"));
    fireEvent.keyDown(first, { key: "End" });
    expect(last.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(last);
    expect(list.contains(view.getByTestId("solir-workspace-add-tab-btn"))).toBe(false);
  });

  it("keeps file headers out of line numbering and preserves changes beginning with signs", () => {
    const patch = [
      "diff --git a/app.ts b/app.ts",
      "index 1337..cafe 100644",
      "--- a/app.ts",
      "+++ b/app.ts",
      "@@ -4,2 +4,2 @@",
      "---i;",
      "\\ No newline at end of file",
      "+++i;",
      " next",
      "",
    ].join("\n");
    const lines = parseUnifiedPatch("app.ts", patch);
    expect(lines.map((line) => line.kind)).toEqual([
      "meta",
      "meta",
      "meta",
      "meta",
      "hunk",
      "del",
      "meta",
      "add",
      "ctx",
    ]);
    expect(lines.at(-1)).toMatchObject({ oldLine: 5, newLine: 5 });
  });

  it("mounts only requested patches in a large diff overview", async () => {
    const { graph } = makeAdeUiTestGraph(false, new Map(), false, { extraFiles: 40 });
    await graph.dispatcher.dispatch({ kind: "project.refreshDiff", projectId: "proj-core" });
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "diff", kind: "diff", title: "Changes", order: 0 },
      activate: true,
      layoutMode: "split",
    });
    const view = render(
      <StaveProvider graph={graph}>
        <RichDiffView />
      </StaveProvider>
    );
    const card = view.getByTestId("solir-diff-card-src/index.ts");
    const toggle = card.querySelector('button[aria-expanded="false"]');
    if (!toggle) throw new Error("Large diff should start collapsed");
    expect(view.container.querySelectorAll("[data-diff-line]")).toHaveLength(0);
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(view.container.querySelectorAll("[data-diff-view-mode]")).toHaveLength(1)
    );
    fireEvent.click(toggle);
    expect(view.container.querySelectorAll("[data-diff-line]")).toHaveLength(0);
    fireEvent.click(view.getByRole("button", { name: "Show file tree" }));
    fireEvent.click(view.getByTestId("solir-file-row-src/utils.ts"));
    await waitFor(() =>
      expect(
        view.getByTestId("solir-diff-card-src/utils.ts").querySelector("[data-diff-line]")
      ).toBeTruthy()
    );
  });

  it("renders RichDiffView unified hunks and lets the file tree and All override focusPath", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({
      kind: "project.refreshDiff",
      projectId: "proj-core",
    });
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "diff", kind: "diff", title: "Changes", order: 0 },
      activate: true,
      layoutMode: "split",
    });
    const view = render(
      <StaveProvider graph={graph}>
        <RichDiffView focusPath="src/index.ts" />
      </StaveProvider>
    );
    expect(view.getByTestId("solir-rich-diff-view")).toBeTruthy();
    expect(view.getByTestId("solir-diff-card-src/index.ts")).toBeTruthy();
    expect(view.queryByTestId("solir-diff-card-src/utils.ts")).toBeNull();
    await waitFor(() =>
      expect(view.container.querySelectorAll('[data-diff-line="hunk"]').length).toBe(1)
    );
    expect(view.container.querySelectorAll('[data-diff-line="add"]').length).toBe(2);
    expect(view.container.querySelectorAll('[data-diff-line="del"]').length).toBe(1);

    const card = view.getByTestId("solir-diff-card-src/index.ts");
    const toggle = card.querySelector("button[aria-expanded]");
    if (!toggle) throw new Error("Missing diff disclosure");
    fireEvent.click(toggle);
    expect(card.querySelector('[data-diff-line="add"]')).toBeNull();
    fireEvent.click(toggle);
    expect(card.querySelector('[data-diff-line="add"]')?.closest("[hidden]")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Show file tree" }));
    const row = view.getByTestId("solir-file-row-src/utils.ts");
    expect(row.getAttribute("title")).toBe("src/utils.ts");
    expect(row.textContent).toContain("utils.ts");
    fireEvent.click(row);
    expect(row.getAttribute("aria-current")).toBe("true");
    await waitFor(() => {
      expect(view.getByTestId("solir-diff-card-src/utils.ts")).toBeTruthy();
      expect(view.queryByTestId("solir-diff-card-src/index.ts")).toBeNull();
    });

    fireEvent.click(view.getByText("All"));
    await waitFor(() => {
      expect(view.getByTestId("solir-diff-card-src/index.ts")).toBeTruthy();
      expect(view.getByTestId("solir-diff-card-src/utils.ts")).toBeTruthy();
    });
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

    const viewer = within(view.getByTestId("solir-code-viewer"));
    const treeButton = viewer.getByRole("button", { name: "Workspace Files" });
    fireEvent.click(treeButton);
    expect(view.queryByTestId("solir-file-row-src/index.ts")).toBeNull();
    fireEvent.click(treeButton);
    const fileRow = viewer.getByTestId("solir-file-row-src/index.ts");
    fireEvent.click(fileRow);
    await expectIndexSource(view);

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
      expect(graph.getState().workbenchOpen).toBe(true);
      expect(view.getByLabelText("Side Chat input")).toBeTruthy();
    });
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
    ).toBeNull();

    expect(
      matchAdeShortcut(
        { key: "2", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false },
        st
      )
    ).toBeNull();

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
  });

  it("renders instant thinking indicator after chat.send and clears pending row once streaming assistant block arrives", async () => {
    const { graph, emit } = makeAdeUiTestGraph(false, new Map(), false);
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    startLiveUpdates(emit);
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    await waitFor(() => expect(graph.getState().composerMode).toBe("workspace"));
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
  });

  it("adds only the reviewed project decision with its source without replacing existing decisions", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const block = {
      id: "message-1",
      sessionId: "sess-1",
      content: "Draft idea",
      role: "assistant",
      kind: "text",
      createdAt: "2026-01-01T12:00:00.000Z",
    } as const;
    const view = render(
      <StaveProvider graph={graph}>
        <ProjectDecisionAction block={block} />
      </StaveProvider>
    );
    fireEvent.click(view.getByTestId("save-project-decision"));
    await waitFor(() =>
      expect(graph.getState().projectMemoryByProjectId["proj-core"]?.revision).toBe("rev-1")
    );
    fireEvent.change(view.getByRole("textbox"), { target: { value: "Keep project read-only" } });
    fireEvent.click(view.getByRole("button", { name: "Save memory" }));
    await waitFor(() =>
      expect(graph.getState().projectMemoryByProjectId["proj-core"]?.revision).toBe("rev-2")
    );
    const saved = graph.getState().projectMemoryByProjectId["proj-core"]?.content;
    expect(saved).toContain("Shared Conventions");
    expect(saved).toContain("Keep project read-only");
    expect(saved).toContain("solir://thread/sess-1#message-1");
    expect(saved).not.toContain("Draft idea");
  });
  it("switches between Threads, Instructions, and Artifacts in Tasks Overview and persists updates", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-core" });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    const overview = await openTasksOverview(view);
    const memoryTab = await overview.findByRole("tab", { name: /^Instructions$/i });
    fireEvent.click(memoryTab);

    const editor = (await view.findByTestId("solir-project-memory-editor")) as HTMLTextAreaElement;
    await waitFor(() => {
      expect(editor.value).toContain("Shared Conventions");
    });

    fireEvent.change(editor, {
      target: { value: "# Updated Conventions\nAlways test with race." },
    });
    const saveBtn = await overview.findByRole("button", { name: /Save instructions/i });
    expect(saveBtn).toBeTruthy();
    const notes = await view.findByTestId("solir-project-notes-editor");
    fireEvent.change(notes, { target: { value: "Check terminal output." } });
    fireEvent.click(await overview.findByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(graph.getState().projectMemoryByProjectId["proj-core"]?.revision).toBe("rev-2");
    });

    const artifactsTab = await overview.findByRole("tab", { name: /Artifacts/i });
    fireEvent.click(artifactsTab);

    const previewBtn = await overview.findByRole("button", { name: /Preview/i });
    fireEvent.click(previewBtn);

    const previewCard = await view.findByTestId("solir-artifact-preview-card");
    await waitFor(() => {
      expect(previewCard.textContent).toContain("Zero issues found.");
    });
    fireEvent.click(memoryTab);
    await waitFor(() => {
      expect(view.getByDisplayValue("# Updated Conventions Always test with race.")).toBeTruthy();
      expect(view.getByDisplayValue("Check terminal output.")).toBeTruthy();
    });
  });

  it("lists delegated threads once and keeps their approval off the main session", async () => {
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
            mainSessionId: "sess-main",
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

    const tree = within(view.getByTestId("solir-project-tree-proj-core"));
    expect(tree.getByText("Fetch schema registry")).toBeTruthy();
    expect(tree.getByText("Build migration")).toBeTruthy();
    expect(tree.queryByTestId("solir-session-approval-sess-main")).toBeNull();
    expect(tree.getByTestId("sidebar-attention")).toBeTruthy();
    expect(view.getByTestId("overview-decision")).toBeTruthy();
    fireEvent.click(tree.getByTestId("sidebar-expand"));
    expect(tree.queryByText("Fetch schema registry")).toBeNull();
    expect(tree.getByTestId("sidebar-attention")).toBeTruthy();
    const toggle = view.getByTestId("project-overview-toggle");
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(toggle);
    expect(await view.findByTestId("overview-attention")).toBeTruthy();

    const overview = await openTasksOverview(view);
    const threadsTab = await overview.findByRole("tab", { name: /^Threads/i });
    fireEvent.click(threadsTab);

    await waitFor(() => {
      expect(view.container.textContent).toContain("Failed");
      expect(view.container.textContent).toContain("Needs Approval");
    });

    const reviewBtn = await overview.findByRole("button", { name: /^Review$/i });
    fireEvent.click(reviewBtn);
    await waitFor(() => {
      expect(graph.getState().activeApprovalModalId).toBeNull();
      expect(graph.getState().projectThreads.selectedId).toBe("sess-th-ap");
      expect(graph.getState().activeSessionId).toBe("sess-main");
    });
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
            mainSessionId: "sess-main",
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

    const overview = await openTasksOverview(view);
    const threadsTab = await overview.findByRole("tab", { name: /^Threads/i });
    fireEvent.click(threadsTab);

    const board = await overview.findByTestId("solir-tasks-kanban-board");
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

    const controls = within(drawer);
    fireEvent.click(controls.getByRole("button", { name: "Worktree & Diff" }));
    expect(drawer.textContent).toContain("solir/fix-auth");

    fireEvent.click(controls.getByRole("button", { name: "Next thread" }));
    expect(drawer.textContent).toContain("Index search service");

    fireEvent.click(controls.getByRole("button", { name: "Previous thread" }));
    expect(drawer.textContent).toContain("Fix flaky auth");

    fireEvent.click(controls.getByRole("button", { name: "Close detail drawer" }));
    expect(view.queryByTestId("solir-thread-detail-drawer")).toBeNull();

    fireEvent.click(overview.getByRole("button", { name: "Grouped List" }));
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
  });
});

async function renderProjectLauncher(prefs = new Map<string, string>()) {
  const { graph, release } = makeAdeUiTestGraph(false, prefs, false);
  const { dispatch } = graph.dispatcher;
  await dispatch({ kind: "session.bootstrap" });
  await dispatch({ kind: "project.select", projectId: "proj-core" });
  await dispatch({ kind: "workspaceTab.new" });
  const view = render(
    <StaveProvider graph={graph}>
      <SolirWorkspace />
    </StaveProvider>
  );
  const panel = within(await view.findByTestId("solir-workbench-newtab"));
  return { view, graph, panel, release };
}

describe("Workspace launcher interactions", () => {
  it("hides the whole panel, excludes a lone launcher from the count and restores the selected tool", async () => {
    const { view, graph } = await renderProjectLauncher();
    const main = within(view.getByRole("main"));
    const hide = () => {
      const strip = within(view.getByTestId("solir-workspace-tab-strip"));
      fireEvent.click(strip.getByRole("button", { name: "Hide tabs" }));
    };
    const show = () => main.getByRole("button", { name: "Show tabs" });
    hide();
    expect(view.queryByTestId("solir-right-panel")).toBeNull();
    const restore = show();
    expect(restore.getAttribute("aria-description")).toBeNull();
    fireEvent.click(restore);
    fireEvent.click(view.getByTestId("solir-newtab-open-files"));
    const files = graph.getState().activeWorkspaceTabId;
    hide();
    expect(show().getAttribute("aria-description")).toBe("1 open tab");
    fireEvent.click(main.getByRole("button", { name: "Enter full view" }));
    expect(view.getByTestId("solir-full-workbench")).toBeTruthy();
    expect(graph.getState().activeWorkspaceTabId).toBe(files);
    fireEvent.keyDown(window, { key: "F", shiftKey: true, metaKey: true });
    expect(view.getByTestId("solir-split-workbench")).toBeTruthy();
    expect(graph.getState().workspaceTabs).toHaveLength(1);
  });

  it("launches an available tool by name and switches to it on the next search", async () => {
    const { view, graph } = await renderProjectLauncher();
    const original = graph.getState().activeWorkspaceTabId;
    const search = () => within(view.getByTestId("solir-workbench-newtab")).getByRole("searchbox");
    fireEvent.change(search(), { target: { value: "changes" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    await view.findByRole("tab", { name: "Changes" });
    expect(graph.getState().workspaceTabs[0]).toMatchObject({ kind: "diff", id: original });
    expect(graph.getState().workspaceShortcuts.clicks.map((c) => c.id)).toEqual(["diff"]);
    fireEvent.click(view.getByTestId("solir-workspace-add-tab-btn"));
    fireEvent.change(search(), { target: { value: "changes" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(graph.getState().workspaceTabs).toHaveLength(1);
    expect(graph.getState().activeWorkspaceTabId).toBe(original);
    expect(graph.getState().workspaceShortcuts.clicks).toHaveLength(1);
  });

  it("requires explicit selection before sending a query to the browser slot", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "workspaceTab.new" });
    const view = render(
      <StaveProvider
        graph={graph}
        registry={{ registeredIds: new Set(["solir.browser"]), setSlot: () => {} }}
      >
        <SolirWorkspace />
      </StaveProvider>
    );
    const box = within(await view.findByTestId("solir-workbench-newtab")).getByRole("searchbox");
    fireEvent.change(box, { target: { value: "release & roadmap" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(graph.getState().workspaceTabs[0]?.kind).toBe("newtab");
    expect(box.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    const chosen = view.getByRole("button", { name: /Google/, current: true });
    expect(box.getAttribute("aria-activedescendant")).toBe(chosen.id);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(graph.getState().workspaceTabs).toMatchObject([
      { kind: "browser", initialUrl: "https://www.google.com/search?q=release%20%26%20roadmap" },
    ]);
  });

  it("expands a tree filter into content search and opens a markdown source line with the keyboard", async () => {
    const { view, graph } = await renderProjectLauncher();
    fireEvent.click(view.getByTestId("solir-newtab-open-files"));
    const field = await view.findByRole("textbox", { name: "Filter files" });
    fireEvent.change(field, { target: { value: "ready" } });
    fireEvent.click(view.getByRole("button", { name: "Find in files" }));
    const dialog = within(await view.findByRole("dialog", { name: "Find in files" }));
    const query = dialog.getByRole("searchbox", { name: "Find in files" });
    expect((query as HTMLInputElement).value).toBe("ready");
    const first = await dialog.findByRole("button", { name: "src/index.ts:2" });
    expect(query.getAttribute("aria-activedescendant")).toBe(first.id);
    fireEvent.keyDown(query, { key: "ArrowDown" });
    fireEvent.keyDown(query, { key: "Enter", isComposing: true });
    const second = dialog.getByRole("button", { name: "guide/index.md:2" });
    expect(query.getAttribute("aria-activedescendant")).toBe(second.id);
    fireEvent.keyDown(query, { key: "Enter" });
    await waitFor(() => expect(view.queryByRole("dialog", { name: "Find in files" })).toBeNull());
    const state = graph.getState();
    expect(state.documents.get(state.activeWorkspaceTabId)).toMatchObject({
      path: "guide/index.md",
      highlightLine: 2,
    });
    expect(state.toolViews.get(state.activeWorkspaceTabId)?.mode).toBe("source");
    expect(state.searchRecall?.queries).toEqual(["ready"]);
  });

  it("opens a suggested file, finds the live document by basename and keeps IME input local", async () => {
    const { view, graph } = await renderProjectLauncher();
    const initial = graph.getState().activeWorkspaceTabId;
    const panel = within(view.getByTestId("solir-workbench-newtab"));
    fireEvent.click(panel.getByRole("button", { name: /index.ts src\/index.ts/ }));
    await expectIndexSource(view);
    expect(graph.getState().activeWorkspaceTabId).toBe(initial);
    fireEvent.click(view.getByTestId("solir-workspace-add-tab-btn"));
    const box = within(view.getByTestId("solir-workbench-newtab")).getByRole("searchbox");
    fireEvent.change(box, { target: { value: "index.ts" } });
    const results = within(view.getByRole("group", { name: "Search results" }));
    const selected = results.getByRole("button", { current: true });
    expect(box.getAttribute("aria-activedescendant")).toBe(selected.id);
    expect(box.getAttribute("aria-controls")).toBe(selected.parentElement?.id);
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(graph.getState().workspaceTabs).toHaveLength(2);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(view.queryByRole("group", { name: "Search results" })).toBeNull();
    expect(box.hasAttribute("aria-controls")).toBe(false);
    expect(box.hasAttribute("aria-activedescendant")).toBe(false);
    fireEvent.change(box, { target: { value: "index.ts" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(graph.getState().workspaceTabs).toHaveLength(1));
    expect(graph.getState().activeWorkspaceTabId).toBe(initial);
    expect(graph.getState().closedTabUndoStack).toEqual([]);
  });
  it("persists keyboard reordering, honors an unpinned shortcut and resets from the menu", async () => {
    const prefs = new Map<string, string>();
    const { view, graph, panel, release } = await renderProjectLauncher(prefs);
    const button = (name: string) => panel.getByRole("button", { name });
    const more = "More tools and shortcut options";
    fireEvent.click(button(more));
    await act(async () => {
      await import("../components/workbench/ShortcutChoices");
    });
    const menu = within(await view.findByRole("dialog", { name: "Shortcuts" }));
    fireEvent.click(menu.getByRole("button", { name: "Customize" }));
    await act(async () => {
      await import("../components/workbench/CustomizeGrid");
    });
    const editor = within(await panel.findByRole("region", { name: "Customize" }));
    fireEvent.keyDown(editor.getByRole("button", { name: "Move Side chat" }), {
      key: "ArrowRight",
    });
    fireEvent.click(button("Pin Files"));
    fireEvent.keyDown(button("Done"), { key: "Escape" });
    expect(document.activeElement).toBe(button(more));
    expect(view.queryByTestId("solir-newtab-open-files")).toBeNull();
    expect(graph.getState().workspaceShortcuts.order[1]).toBe("sidechat");
    cleanup();
    release();
    const restored = await renderProjectLauncher(prefs);
    expect(restored.graph.getState().workspaceShortcuts.order[1]).toBe("sidechat");
    fireEvent.click(restored.panel.getByRole("button", { name: more }));
    const options = within(await restored.view.findByRole("dialog", { name: "Shortcuts" }));
    fireEvent.click(options.getByRole("button", { name: "Reset to default" }));
    expect(restored.view.getByTestId("solir-newtab-open-files")).toBeTruthy();
    expect(restored.graph.getState().workspaceShortcuts.pins).toBeNull();
  });
  it("leaves the focused terminal, modal and composing text alone while matching workspace shortcuts", async () => {
    const { graph, view } = await renderProjectLauncher();
    const key = { key: "t", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false };
    const state = graph.getState();
    expect(matchAdeShortcut(key, state)).toEqual({ kind: "workspaceTab.new" });
    expect(matchAdeShortcut({ ...key, key: "E", shiftKey: true }, state)).toEqual({
      kind: "ui.setWorkbenchTab",
      tab: "files",
    });
    const ctrl = { ...key, metaKey: false, ctrlKey: true, key: "Tab" };
    expect(matchAdeShortcut({ ...ctrl, key: "G", shiftKey: true }, state)).toEqual({
      kind: "ui.setWorkbenchTab",
      tab: "diff",
    });
    expect(matchAdeShortcut({ ...key, key: "b", code: "KeyB", altKey: true }, state)).toEqual({
      kind: "ui.setWorkbenchTab",
      tab: "diff",
    });
    expect(matchAdeShortcut(ctrl, state)).toEqual({
      kind: "workspaceTab.cycleFocus",
      direction: "next",
    });
    expect(matchAdeShortcut({ ...ctrl, shiftKey: true }, state)).toEqual({
      kind: "workspaceTab.cycleFocus",
      direction: "prev",
    });
    expect(matchAdeShortcut(ctrl, { ...state, activeTab: "settings" })).toBeNull();
    expect(matchAdeShortcut({ ...key, isComposing: true }, state)).toBeNull();
    expect(matchAdeShortcut(key, { ...state, spotlightOpen: true })).toBeNull();
    expect(
      matchAdeShortcut(
        { ...key, key: "w", ctrlKey: true, metaKey: false },
        { ...state, workbenchTab: "terminal" }
      )
    ).toBeNull();
    fireEvent.keyDown(view.getByRole("searchbox", { name: "Search files or enter a URL" }), key);
    expect(graph.getState().workspaceTabs).toHaveLength(2);
    expect(
      matchAdeShortcut({ ...key, key: "w", code: "KeyW", altKey: true }, graph.getState())
    ).toEqual({
      kind: "workspaceTab.closeMany",
      viewKey: state.sessionViewKey,
      tabIds: [state.activeWorkspaceTabId],
    });
    fireEvent.keyDown(window, { ...key, key: "w" });
    expect(graph.getState().activeWorkspaceTabId).toBe(state.activeWorkspaceTabId);
  });
});

it("dismisses a close-all prompt without changing tabs, then closes only the confirmed group", async () => {
  const { view, graph } = await renderProjectLauncher();
  const { dispatch } = graph.dispatcher;
  fireEvent.click(view.getByTestId("solir-newtab-open-files"));
  const fileTab = await view.findByRole("tab", { name: "Files" });
  fireEvent.click(view.getByTestId("solir-workspace-add-tab-btn"));
  const prompt = async () => {
    fireEvent.contextMenu(fileTab);
    fireEvent.click(await view.findByRole("menuitem", { name: "Close all tabs" }));
    return within(await view.findByRole("alertdialog"));
  };
  fireEvent.click((await prompt()).getByRole("button", { name: "Cancel" }));
  expect(graph.getState().workspaceTabs).toHaveLength(2);
  const dialog = await prompt();
  await act(() => dispatch({ kind: "workspaceTab.new" }));
  const id = graph.getState().activeWorkspaceTabId;
  fireEvent.click(dialog.getByRole("button", { name: "Close all tabs" }));
  expect(graph.getState().workspaceTabs.map((tab) => tab.id)).toEqual([id]);
});
