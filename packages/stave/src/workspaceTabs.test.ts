import { durablePanel } from "./state/panelStorage";
import { selectedFile } from "./state/fileDocuments";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  BootstrapResponseSchema,
  ClefOp,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  FRAME_KIND,
  fromBinary,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  StatusCode,
  toArrayBuffer,
  toBinary,
  WriteFileResponseSchema,
  WorktreeCreateRequestSchema,
  WorktreeCreateResponseSchema,
  WorktreeDeleteRequestSchema,
  WorktreeDeleteResponseSchema,
  WorktreeListRequestSchema,
  WorktreeListResponseSchema,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  type WorkspaceTabDescriptor,
  closeWorkspaceTabWithOpenerFocus,
  createObjectGraph,
  cycleWorkspaceLayoutMode,
  parseExternalAppIntent,
  popClosedTabUndo,
  promotePreviewTab,
  pushClosedTabUndo,
} from "./index";

interface RecordedRpc {
  readonly op: ClefOp;
  readonly payload: Uint8Array;
}

function makeAdeTestHarness(options?: {
  readonly diffPatch?: () => string;
  readonly bootstrapProjects?: readonly {
    readonly id: string;
    readonly name: string;
    readonly dir: string;
  }[];
  readonly deferredReads?: Array<(text: string) => void>;
  readonly deferredWrites?: Array<() => void>;
}) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const rpcs: RecordedRpc[] = [];
  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const rpcHandlers: Readonly<Record<number, (reqId: string, payload: Uint8Array) => void>> = {
    [ClefOp.SESSION_BOOTSTRAP]: (reqId) => {
      const projects = (options?.bootstrapProjects ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        dir: p.dir,
        dirs: [p.dir],
        branch: "main",
        coordinatorTool: "claude",
        isGitRepo: true,
        archived: false,
      }));
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: BigInt(4),
            projects,
          })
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
                path: "/repo",
                branch: "main",
                headSha: "abc1234",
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
              headSha: "def5678",
              isMain: false,
              dirty: false,
            },
          })
        )
      );
    },
    [ClefOp.WORKTREE_DELETE]: (reqId, payload) => {
      const body = fromBinary(WorktreeDeleteRequestSchema, payload);
      replyOk(
        reqId,
        toBinary(
          WorktreeDeleteResponseSchema,
          create(WorktreeDeleteResponseSchema, {
            projectId: body.projectId,
            worktreeId: body.worktreeId,
            path: body.path,
            deleted: true,
          })
        )
      );
    },
    [ClefOp.GIT_STATUS]: (reqId) => replyOk(reqId, new Uint8Array()),
    [ClefOp.PROJECT_WRITE_FILE]: (reqId) =>
      options?.deferredWrites?.push(() =>
        replyOk(
          reqId,
          toBinary(WriteFileResponseSchema, create(WriteFileResponseSchema, { revision: "r2" }))
        )
      ),
    [ClefOp.PROJECT_LIST_FILES]: (reqId) => replyOk(reqId, new Uint8Array()),
    [ClefOp.PROJECT_LIST_THREADS]: (reqId) => replyOk(reqId, new Uint8Array()),
    [ClefOp.PROJECT_DIFF]: (reqId, payload) => {
      const body = fromBinary(ProjectDiffRequestSchema, payload);
      let filePath = "src/main.ts";
      if (body.projectId === "proj-2") filePath = "pkg/helper.ts";
      replyOk(
        reqId,
        toBinary(
          ProjectDiffResponseSchema,
          create(ProjectDiffResponseSchema, {
            projectId: body.projectId || "proj-1",
            files: [
              {
                path: filePath,
                added: 3,
                deleted: 1,
                patch: options?.diffPatch?.() ?? "@@ -1,2 +1,4 @@\n-old\n+new",
              },
            ],
          })
        )
      );
    },
    [ClefOp.PROJECT_READ_FILE]: (reqId, payload) => {
      const body = fromBinary(ReadFileRequestSchema, payload);
      if (options?.deferredReads) {
        options.deferredReads.push((content) =>
          replyOk(
            reqId,
            toBinary(
              ReadFileResponseSchema,
              create(ReadFileResponseSchema, { relPath: body.relPath, revision: "r1", content })
            )
          )
        );
        return;
      }
      if (body.relPath === "missing.ts") {
        emit(
          encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
            reqId,
            ok: false,
            error: {
              code: StatusCode.NOT_FOUND,
              reason: "ERR_NOT_FOUND",
              detail: "file not found",
            },
          })
        );
        return;
      }
      replyOk(
        reqId,
        toBinary(
          ReadFileResponseSchema,
          create(ReadFileResponseSchema, {
            relPath: body.relPath,
            content: `export const file = "${body.relPath}";\nexport const ok = true;`,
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
        rpcs.push({ op: req.op, payload: req.payload });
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
          signatureHex: "11".repeat(64),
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
  return { graph, rpcs };
}

describe("Pure Workspace Tab Topology (ClefInvariants.lean parity)", () => {
  const baseTabs: readonly WorkspaceTabDescriptor[] = [
    { id: "tab-a", kind: "diff", title: "A", order: 0, pinned: true, isPreview: false },
    { id: "tab-b", kind: "files", title: "B", order: 1, isPreview: true, openerTabId: "tab-a" },
    { id: "tab-c", kind: "terminal", title: "C", order: 2, isPreview: true, openerTabId: "tab-a" },
  ];

  it("closeWorkspaceTabWithOpenerFocus returns openerTabId when present and falls back cleanly", () => {
    const res = closeWorkspaceTabWithOpenerFocus(baseTabs, "tab-c", "tab-c");
    expect(res.activeTabId).toBe("tab-a");
    expect(res.tabs.map((t) => t.id)).toEqual(["tab-a", "tab-b"]);

    const withoutOpener = closeWorkspaceTabWithOpenerFocus(
      [{ id: "only", kind: "diff", title: "Only", order: 0 }],
      "only",
      "only"
    );
    expect(withoutOpener.tabs).toEqual([]);
    expect(withoutOpener.activeTabId).toBeNull();
  });

  it("promotePreviewTab clears isPreview while strictly preserving tab order", () => {
    const promoted = promotePreviewTab(baseTabs, "tab-b");
    expect(promoted.map((t) => t.id)).toEqual(["tab-a", "tab-b", "tab-c"]);
    expect(promoted[1]?.isPreview).toBe(false);
    expect(promoted[1]?.pinned).not.toBe(true);
    expect(promoted[2]?.isPreview).toBe(true);
  });

  it("pushClosedTabUndo and popClosedTabUndo maintain LIFO undo stack", () => {
    let stack = pushClosedTabUndo([], baseTabs[1] ?? null);
    stack = pushClosedTabUndo(stack, baseTabs[2] ?? null);
    const first = popClosedTabUndo(stack);
    expect(first.restored?.id).toBe("tab-c");
    const second = popClosedTabUndo(first.stack);
    expect(second.restored?.id).toBe("tab-b");
    expect(popClosedTabUndo(second.stack).restored).toBeNull();
  });

  it("cycleWorkspaceLayoutMode cycles chat -> split -> full -> chat", () => {
    expect(cycleWorkspaceLayoutMode("chat")).toBe("split");
    expect(cycleWorkspaceLayoutMode("split")).toBe("full");
    expect(cycleWorkspaceLayoutMode("full")).toBe("chat");
  });
});

describe("Stave ADE v1 Controllers & Bootstrap Mapping", () => {
  it("distinguishes the launcher from a workbench tab and parses native actions", async () => {
    const { graph } = makeAdeTestHarness();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "ui.toggleWorkbench" });
    expect(graph.getState().workbenchTab).toBeNull();
    expect(graph.getState().workbenchOpen).toBe(true);
    const action = parseExternalAppIntent({ kind: "ui.setWorkbenchTab", tab: "mcp" });
    if (!action) throw new Error("Missing MCP tab intent");
    await dispatch(action);
    expect(graph.getState().workbenchTab).toBe("mcp");
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "mcp" });
    expect(graph.getState().workspaceTabs.map((tab) => tab.kind)).toEqual(["newtab", "mcp"]);
    await dispatch({ kind: "workspaceTab.close", tabId: "tab-mcp" });
    expect(graph.getState().workbenchTab).toBeNull();
    expect(() =>
      parseExternalAppIntent({ kind: "ui.setWorkbenchTab", tab: "approvals" })
    ).toThrow();
    graph.dispose();
  });

  it("opens all changes even when a file-specific diff tab already exists", async () => {
    const { graph } = makeAdeTestHarness();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: "diff:src/app.ts",
        kind: "diff",
        targetId: "src/app.ts",
        title: "app.ts",
        order: 0,
      },
      activate: true,
    });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    const { workspaceTabs, activeWorkspaceTabId } = graph.getState();
    expect(workspaceTabs.filter((tab) => tab.kind === "diff")).toHaveLength(2);
    expect(workspaceTabs.find((tab) => tab.id === activeWorkspaceTabId)?.targetId).toBeUndefined();
    expect(activeWorkspaceTabId).toBe("tab-diff");
    graph.dispose();
  });

  it("boots with an empty local panel", async () => {
    const { graph } = makeAdeTestHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const st = graph.getState();
    expect(st.workspaceLayoutMode).toBe("chat");
    expect(st.activeWorkspaceTabId).toBe("");
    expect(st.workspaceTabs).toEqual([]);
    graph.dispose();
  });

  it("handles local focus, preview promotion, undo, reordering and layout without RPCs", async () => {
    const { graph, rpcs } = makeAdeTestHarness();
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "t-root", kind: "diff", title: "Root", order: 0, pinned: true },
      activate: true,
    });
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: {
        id: "t-child",
        kind: "files",
        title: "Child",
        order: 1,
        isPreview: true,
        openerTabId: "t-root",
      },
      activate: true,
    });
    await graph.dispatcher.dispatch({ kind: "workspaceTab.promote", tabId: "t-child" });
    expect(graph.getState().workspaceTabs.find((t) => t.id === "t-child")?.isPreview).toBe(false);

    await graph.dispatcher.dispatch({ kind: "workspaceTab.close", tabId: "t-child" });
    expect(graph.getState().activeWorkspaceTabId).toBe("t-root");
    expect(graph.getState().closedTabUndoStack).toHaveLength(1);

    await graph.dispatcher.dispatch({ kind: "workspaceTab.undoClose" });
    expect(graph.getState().activeWorkspaceTabId).toBe("t-child");
    expect(graph.getState().closedTabUndoStack).toHaveLength(0);

    await graph.dispatcher.dispatch({ kind: "workspace.cycleLayoutMode" });
    expect(graph.getState().workspaceLayoutMode).toBe("full");
    await graph.dispatcher.dispatch({
      kind: "workspace.setFullComposerCollapsed",
      collapsed: true,
    });
    expect(graph.getState().fullComposerCollapsed).toBe(true);
    await graph.dispatcher.dispatch({
      kind: "workspaceTab.reorder",
      tabIds: ["t-child", "t-root"],
    });
    await graph.dispatcher.dispatch({ kind: "workspaceTab.select", tabId: "t-root" });
    expect(graph.getState().workspaceTabs.map((tab) => tab.id)).toEqual(["t-child", "t-root"]);
    expect(rpcs).toEqual([]);
    graph.dispose();
  });

  it("keeps primary navigation independent of worktrees", async () => {
    const { graph } = makeAdeTestHarness();
    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "market" });
    expect(graph.getState().activeTab).toBe("market");
    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "employees" });
    expect(graph.getState().activeTab).toBe("employees");

    await graph.dispatcher.dispatch({ kind: "worktree.list", projectId: "proj-1" });
    expect(graph.getState().worktreesByProjectId["proj-1"]).toHaveLength(1);

    await graph.dispatcher.dispatch({
      kind: "worktree.create",
      projectId: "proj-1",
      name: "feat-ade",
      branch: "feat/ade",
    });
    expect(graph.getState().worktreesByProjectId["proj-1"]).toHaveLength(2);
    expect(graph.getState().activeWorktreePathByProjectId["proj-1"]).toContain("feat-ade");

    await graph.dispatcher.dispatch({
      kind: "worktree.delete",
      projectId: "proj-1",
      worktreeId: "feat-ade",
      path: "/sandbox/worktrees/proj-1/feat-ade",
    });
    expect(graph.getState().worktreesByProjectId["proj-1"]).toHaveLength(1);

    await graph.dispatcher.dispatch({ kind: "project.refreshDiff", projectId: "proj-1" });
    expect(graph.getState().diffs[0]?.path).toBe("src/main.ts");

    const parsed = parseExternalAppIntent({
      kind: "worktree.create",
      projectId: "proj-1",
      name: "wt-a",
    });
    expect(parsed.kind).toBe("worktree.create");
    expect(() => parseExternalAppIntent({ kind: "ade.setMode", mode: "hollow" })).toThrow();
    graph.dispose();
  });

  it("wires project.readFile over CLEF_OP_PROJECT_READ_FILE with error handling and L0 parsing", async () => {
    const { graph, rpcs } = makeAdeTestHarness({
      bootstrapProjects: [{ id: "proj-1", name: "solir-core", dir: "/repo" }],
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/main.ts",
    });
    expect(rpcs.some((r) => r.op === ClefOp.PROJECT_READ_FILE)).toBe(true);
    expect(selectedFile(graph.getState()).path).toBe("src/main.ts");
    expect(selectedFile(graph.getState()).content).toContain('export const file = "src/main.ts"');
    expect(selectedFile(graph.getState()).loading).toBe(false);
    expect(selectedFile(graph.getState()).error).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "missing.ts",
    });
    expect(selectedFile(graph.getState()).content).toBeNull();
    expect(selectedFile(graph.getState()).loading).toBe(false);
    expect(selectedFile(graph.getState()).error).toContain("file not found");

    const parsed = parseExternalAppIntent({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/main.ts",
    });
    expect(parsed).toEqual({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/main.ts",
    });
    graph.dispose();
  });

  it("tracks the visible tab on workspaceTab.upsert/select in split mode and reuses the project diff without refetching", async () => {
    const { graph, rpcs } = makeAdeTestHarness({
      bootstrapProjects: [
        { id: "proj-1", name: "core", dir: "/repo/core" },
        { id: "proj-2", name: "extra", dir: "/repo/extra" },
      ],
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-files", kind: "files", title: "Files", order: 0 },
      activate: true,
      layoutMode: "split",
    });
    expect(graph.getState().workbenchTab).toBe("files");
    expect(graph.getState().workbenchOpen).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-threads", kind: "threads", title: "Threads", order: 1 },
      activate: true,
      layoutMode: "split",
    });
    expect(graph.getState().workbenchTab).toBe("threads");
    expect(graph.getState().workbenchOpen).toBe(true);

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-sidechat", kind: "sidechat", title: "Side Chat", order: 2 },
      activate: true,
      layoutMode: "split",
    });
    expect(graph.getState().workbenchTab).toBe("sidechat");
    expect(graph.getState().workbenchOpen).toBe(true);

    await graph.dispatcher.dispatch({ kind: "workspaceTab.select", tabId: "tab-files" });
    expect(graph.getState().workbenchTab).toBe("files");
    expect(graph.getState().workbenchOpen).toBe(true);

    await graph.dispatcher.dispatch({ kind: "project.select", projectId: "proj-2" });
    await graph.dispatcher.dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    expect(graph.getState().workbenchTab).toBe("diff");
    const diffs = rpcs.filter((r) => r.op === ClefOp.PROJECT_DIFF);
    expect(diffs.map((r) => fromBinary(ProjectDiffRequestSchema, r.payload).projectId)).toEqual([
      "proj-2",
    ]);
    expect(graph.getState().diffs.map((d) => d.path)).toEqual(["pkg/helper.ts"]);

    graph.dispose();
  });

  it("starts in chat without a saved panel, exits full on workbench toggle or last tab close, and routes single-rail destinations", async () => {
    const { graph } = makeAdeTestHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    expect(graph.getState().workspaceLayoutMode).toBe("chat");
    expect(graph.getState().workbenchOpen).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-browser", kind: "browser", title: "Browser", order: 0 },
      activate: true,
      layoutMode: "full",
    });
    expect(graph.getState().workspaceLayoutMode).toBe("full");

    await graph.dispatcher.dispatch({ kind: "ui.toggleWorkbench" });
    expect(graph.getState().workspaceLayoutMode).toBe("split");
    expect(graph.getState().workbenchOpen).toBe(true);

    await graph.dispatcher.dispatch({ kind: "workspace.setLayoutMode", mode: "full" });
    expect(graph.getState().workspaceLayoutMode).toBe("full");

    await graph.dispatcher.dispatch({ kind: "workspaceTab.close", tabId: "tab-browser" });
    expect(graph.getState().workspaceLayoutMode).toBe("chat");
    expect(graph.getState().workbenchOpen).toBe(false);

    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "automation" });
    expect(graph.getState().activeTab).toBe("automation");

    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "market" });
    expect(graph.getState().activeTab).toBe("market");

    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "chat" });
    expect(graph.getState().activeTab).toBe("chat");

    graph.dispose();
  });
});

describe("Document ownership", () => {
  it.each([false, true])(
    "refreshes changed files without replacing a newer draft (%s)",
    async (edit) => {
      const deferredReads: Array<(text: string) => void> = [];
      let patch = "+before";
      const { graph } = makeAdeTestHarness({
        diffPatch: () => patch,
        deferredReads,
        bootstrapProjects: [{ id: "proj-1", name: "solir", dir: "/repo" }],
      });
      const { dispatch } = graph.dispatcher;
      await dispatch({ kind: "session.bootstrap" });
      await dispatch({ kind: "project.select", projectId: "proj-1" });
      patch = "+after";
      const first = dispatch({
        kind: "project.readFile",
        projectId: "proj-1",
        path: "src/main.ts",
      });
      deferredReads[0]?.("before");
      await first;
      await dispatch({ kind: "project.refreshDiff", projectId: "proj-1" });
      expect(deferredReads).toHaveLength(2);
      const state = graph.getState();
      if (edit)
        await dispatch({
          kind: "file.edit",
          viewKey: state.sessionViewKey,
          tabId: state.activeWorkspaceTabId,
          content: "draft",
        });
      deferredReads[1]?.("after");
      let expected = "after";
      if (edit) expected = "before";
      await vi.waitFor(() => expect(selectedFile(graph.getState()).content).toBe(expected));
      if (edit) expect(selectedFile(graph.getState()).draft).toBe("draft");
      await dispatch({ kind: "project.refreshDiff", projectId: "proj-1" });
      expect(deferredReads).toHaveLength(2);
      graph.dispose();
    }
  );

  it("replaces one file preview, preserves edits, and closes to the opener", async () => {
    const deferredReads: Array<(text: string) => void> = [];
    const { graph } = makeAdeTestHarness({ deferredReads });
    const { dispatch } = graph.dispatcher;
    const read = (path: string) => dispatch({ kind: "project.readFile", projectId: "p", path });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "terminal" });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    const a = read("src/a.ts");
    const b = read("./src//b.ts");
    deferredReads[1]?.("second");
    await b;
    deferredReads[0]?.("first");
    await a;
    const state = graph.getState();
    expect(state.workspaceTabs.map((t) => t.kind)).toEqual(["terminal", "diff", "files"]);
    expect(selectedFile(state)).toMatchObject({ path: "src/b.ts", content: "second" });
    const tabId = state.activeWorkspaceTabId;
    const edit = (content: string) =>
      dispatch({ kind: "file.edit", viewKey: state.sessionViewKey, tabId, content });
    await edit("modified");
    const c = read("src/c.ts");
    deferredReads[2]?.("third");
    await c;
    expect(graph.getState().workspaceTabs.map((t) => t.targetId)).toEqual([
      undefined,
      undefined,
      "src/b.ts",
      "src/c.ts",
    ]);
    expect(graph.getState().workspaceTabs[2]?.pinned).not.toBe(true);
    await dispatch({ kind: "workspaceTab.close", tabId: graph.getState().activeWorkspaceTabId });
    expect(selectedFile(graph.getState()).draft).toBe("modified");
    await dispatch({ kind: "workspaceTab.close", tabId });
    expect(graph.getState().activeWorkspaceTabId).toBe(tabId);
    await edit("second");
    await dispatch({ kind: "workspaceTab.close", tabId });
    expect(graph.getState().activeWorkspaceTabId).toBe("tab-diff");
    graph.dispose();
  });
  it("rejects stale reads of the same target and preserves typing during save", async () => {
    const deferredReads: Array<(text: string) => void> = [];
    const deferredWrites: Array<() => void> = [];
    const { graph } = makeAdeTestHarness({ deferredReads, deferredWrites });
    const { dispatch } = graph.dispatcher;
    const read = () => dispatch({ kind: "project.readFile", projectId: "p", path: "main.ts" });
    const first = read();
    const second = read();
    deferredReads[1]?.("latest");
    await second;
    deferredReads[0]?.("stale");
    await first;
    expect(selectedFile(graph.getState()).content).toBe("latest");
    const pending = dispatch({
      kind: "file.save",
      projectId: "p",
      relPath: "main.ts",
      content: "save",
      expectedRevision: "r1",
    });
    const state = graph.getState();
    await dispatch({ kind: "workspaceTab.close", tabId: state.activeWorkspaceTabId });
    expect(graph.getState().fileClose).toBeUndefined();
    expect(selectedFile(graph.getState()).saving).toBe(true);
    await dispatch({
      kind: "file.edit",
      tabId: state.activeWorkspaceTabId,
      viewKey: state.sessionViewKey,
      content: "still editing",
    });
    deferredWrites[0]?.();
    await pending;
    expect(selectedFile(graph.getState())).toMatchObject({
      content: "save",
      draft: "still editing",
      revision: "r2",
      saving: false,
    });
    graph.dispose();
  });
});

it("never revives process-local webviews or terminal IDs after a cold start", () => {
  const resources = [
    { id: "browser", kind: "browser", title: "Page", targetId: "tab-1", pinned: true },
    { id: "terminal", kind: "terminal", title: "Shell", targetId: "pty-1" },
  ];
  const saved = {
    workspaceTabs: resources,
    activeWorkspaceTabId: "browser",
    workspaceLayoutMode: "split",
  };
  expect(durablePanel(saved)).toEqual({
    workspaceTabs: [],
    activeWorkspaceTabId: "",
    workspaceLayoutMode: "chat",
    summaryOpen: false,
  });
  expect(durablePanel({ ...saved, summaryOpen: true })).toEqual({
    workspaceTabs: [],
    activeWorkspaceTabId: "",
    workspaceLayoutMode: "chat",
    summaryOpen: true,
  });
  const file = { id: "file", kind: "files", title: "Notes", targetId: "notes.md", pinned: true };
  const restored = durablePanel({ ...saved, workspaceTabs: [...resources, file] });
  expect(restored.workspaceTabs).toMatchObject([file]);
  expect(restored.activeWorkspaceTabId).toBe("file");
  expect(restored.workspaceLayoutMode).toBe("split");
});

describe("Workspace launcher and tab menu", () => {
  it("restores the last closed tool after reopening the empty workspace without reusing its identity", async () => {
    const { graph } = makeAdeTestHarness();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "ui.toggleWorkbench" });
    const first = graph.getState().activeWorkspaceTabId;
    await dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: first, kind: "diff", title: "Review", order: 0 },
      activate: true,
    });
    await dispatch({ kind: "workspaceTab.close", tabId: first });
    expect(graph.getState().workspaceLayoutMode).toBe("chat");
    await dispatch({ kind: "ui.toggleWorkbench" });
    const next = graph.getState().activeWorkspaceTabId;
    expect(next).not.toBe(first);
    await dispatch({ kind: "workspaceTab.undoClose" });
    expect(graph.getState().workspaceTabs).toMatchObject([
      { id: next, kind: "newtab" },
      { id: first, kind: "diff", title: "Review" },
    ]);
    expect(graph.getState().activeWorkspaceTabId).toBe(first);
    graph.dispose();
  });

  it("inserts to the right in full view and returns to the opener on close", async () => {
    const { graph, rpcs } = makeAdeTestHarness();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    await dispatch({ kind: "workspace.setLayoutMode", mode: "full" });
    await dispatch({ kind: "workspaceTab.new", afterId: "tab-diff" });
    const id = graph.getState().activeWorkspaceTabId;
    expect(graph.getState().workspaceTabs.map((t) => [t.id, t.order])).toEqual([
      ["tab-diff", 0],
      [id, 1],
      ["tab-files", 2],
    ]);
    expect(graph.getState().workspaceTabs[1]).toMatchObject({
      kind: "newtab",
      openerTabId: "tab-diff",
    });
    expect(graph.getState().workspaceLayoutMode).toBe("full");
    await dispatch({ kind: "workspaceTab.close", tabId: id });
    expect(graph.getState().activeWorkspaceTabId).toBe("tab-diff");
    await dispatch({ kind: "workspaceTab.new", afterId: "gone" });
    expect(graph.getState().workspaceTabs).toHaveLength(2);
    expect(rpcs).toHaveLength(0);
    graph.dispose();
  });

  it("consumes only a live launcher once, leaves siblings intact and keeps launchers out of undo", async () => {
    const { graph } = makeAdeTestHarness();
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    await dispatch({ kind: "workspaceTab.new" });
    const first = graph.getState().activeWorkspaceTabId;
    await dispatch({ kind: "workspaceTab.new" });
    const second = graph.getState().activeWorkspaceTabId;
    const select = (replaceTabId: string, tabId = "tab-files") =>
      dispatch({ kind: "workspaceTab.select", tabId, replaceTabId });
    await select(first);
    await select(second, "gone");
    expect(graph.getState().activeWorkspaceTabId).toBe(second);
    expect(graph.getState().workspaceTabs).toHaveLength(3);
    await select(second);
    await select("tab-files", first);
    expect(graph.getState().activeWorkspaceTabId).toBe("tab-files");
    expect(graph.getState().workspaceTabs.map((t) => t.id)).toEqual(["tab-files", first]);
    expect(graph.getState().closedTabUndoStack).toEqual([]);
    graph.dispose();
  });

  it("promotes renamed previews, restores names on reopen and rejects blank or oversized labels", async () => {
    const { graph } = makeAdeTestHarness();
    const { dispatch } = graph.dispatcher;
    const tab = {
      id: "file-a",
      kind: "files",
      title: "a.ts",
      targetId: "a.ts",
      isPreview: true,
      order: 0,
    };
    await dispatch({ kind: "workspaceTab.upsert", tab });
    for (const title of ["  Entry  ", " ", "x".repeat(101)])
      await dispatch({ kind: "workspaceTab.rename", tabId: tab.id, title });
    expect(durablePanel(graph.getState()).workspaceTabs[0]).toMatchObject({
      customTitle: "Entry",
      title: "a.ts",
      isPreview: false,
    });
    await dispatch({ kind: "workspaceTab.close", tabId: tab.id });
    await dispatch({ kind: "workspaceTab.undoClose" });
    expect(graph.getState().workspaceTabs[0]?.customTitle).toBe("Entry");
    await dispatch({ kind: "workspaceTab.new" });
    await dispatch({
      kind: "workspaceTab.rename",
      tabId: graph.getState().activeWorkspaceTabId,
      title: "Unexpected",
    });
    expect(graph.getState().workspaceTabs[1]?.customTitle).toBeUndefined();
    graph.dispose();
  });

  it("isolates session tabs from window preferences and rejects late choices in another project", async () => {
    const { graph } = makeAdeTestHarness({
      bootstrapProjects: [
        { id: "p", name: "A", dir: "/a" },
        { id: "q", name: "B", dir: "/b" },
      ],
    });
    const { dispatch } = graph.dispatcher;
    await dispatch({ kind: "session.bootstrap" });
    await dispatch({ kind: "project.select", projectId: "p" });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    await dispatch({ kind: "workspaceTab.new" });
    const source = graph.getState().activeWorkspaceTabId;
    await dispatch({ kind: "workspace.setShortcuts", order: ["files", "diff"], pins: ["diff"] });
    await dispatch({ kind: "workspace.setLayoutMode", mode: "chat" });
    await dispatch({ kind: "project.select", projectId: "q" });
    await dispatch({ kind: "ui.setWorkbenchTab", tab: "files" });
    await dispatch({ kind: "workspaceTab.new" });
    const destination = graph.getState().activeWorkspaceTabId;
    await dispatch({ kind: "workspaceTab.select", tabId: "tab-files", replaceTabId: source });
    await dispatch({ kind: "workspace.setShortcuts", order: ["browser"], pins: ["diff"] });
    expect(graph.getState().workspaceShortcuts.pins).toEqual(["diff"]);
    expect(graph.getState().workspaceLayoutMode).toBe("split");
    expect(graph.getState().activeWorkspaceTabId).toBe(destination);
    await dispatch({ kind: "workspace.resetShortcuts" });
    expect(graph.getState().workspaceShortcuts.pins).toBeNull();
    await dispatch({ kind: "project.select", projectId: "p" });
    expect(graph.getState().workspaceLayoutMode).toBe("chat");
    await dispatch({ kind: "ui.toggleWorkbench" });
    expect(graph.getState().activeWorkspaceTabId).toBe(source);
    graph.dispose();
  });
});

it("commits a group close once, preserves newly protected tabs and ignores a stale confirmation", async () => {
  const deferredReads: Array<(text: string) => void> = [];
  const { graph } = makeAdeTestHarness({ deferredReads });
  const { dispatch } = graph.dispatcher;
  const upload = (id: string) =>
    dispatch({ kind: "workspaceTab.upsert", tab: { id, kind: "diff", title: id, order: 0 } });
  await upload("pinned");
  await upload("detached");
  await upload("one");
  await upload("two");
  const read = dispatch({ kind: "project.readFile", projectId: "p", path: "src/changes.ts" });
  deferredReads[0]?.("file");
  await read;
  const {
    activeWorkspaceTabId: doc,
    workspaceTabs,
    sessionViewKey: viewKey,
    activeSessionId,
  } = graph.getState();
  const tabIds = workspaceTabs.map((tab) => tab.id);
  await dispatch({ kind: "workspaceTab.closeMany", tabIds, viewKey: "stale" });
  expect(graph.getState().workspaceTabs).toHaveLength(5);
  await dispatch({ kind: "file.edit", tabId: doc, viewKey, content: "not saved" });
  await dispatch({ kind: "workspaceTab.setPinned", tabId: "pinned", pinned: true });
  await dispatch({
    kind: "window.setTabDetached",
    tabId: JSON.stringify([activeSessionId, "detached"]),
    detached: true,
  });
  await upload("later");
  const changes: number[] = [];
  const off = graph.subscribe(() => changes.push(graph.getState().workspaceTabs.length));
  await dispatch({ kind: "workspaceTab.closeMany", tabIds, viewKey });
  off();
  expect(new Set(changes)).toEqual(new Set([4]));
  expect(graph.getState().workspaceTabs.map((t) => t.id)).toEqual([
    "pinned",
    "detached",
    doc,
    "later",
  ]);
  expect(graph.getState().documents.get(doc)?.draft).toBe("not saved");
  await dispatch({ kind: "workspaceTab.undoClose" });
  expect(graph.getState().activeWorkspaceTabId).toBe("one");
  await dispatch({ kind: "workspaceTab.undoClose" });
  expect(graph.getState().activeWorkspaceTabId).toBe("two");
  graph.dispose();
});
