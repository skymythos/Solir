import { describe, expect, it } from "vitest";
import {
  BootstrapResponseSchema,
  ClefOp,
  CloseWorkspaceTabRequestSchema,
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
  SelectWorkspaceTabRequestSchema,
  StatusCode,
  toArrayBuffer,
  toBinary,
  UpsertWorkspaceTabRequestSchema,
  WorkspaceTabsStateSchema,
  WorktreeCreateRequestSchema,
  WorktreeCreateResponseSchema,
  WorktreeDeleteRequestSchema,
  WorktreeDeleteResponseSchema,
  WorktreeListRequestSchema,
  WorktreeListResponseSchema,
  type WorkspaceTabDescriptor,
} from "@solir/protocol";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  ADE_MODE_REGISTRY,
  closeWorkspaceTabWithOpenerFocus,
  createObjectGraph,
  cycleWorkspaceLayoutMode,
  MAX_PINNED_DESTINATIONS,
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
  readonly bootstrapProjects?: readonly {
    readonly id: string;
    readonly name: string;
    readonly dir: string;
  }[];
  readonly bootstrapLayoutMode?: string;
  readonly bootstrapEmptyTabs?: boolean;
}) {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const rpcs: RecordedRpc[] = [];
  let serverTabs: {
    id: string;
    kind: string;
    title: string;
    targetId: string;
    projectId: string;
    sessionId: string;
    pinned: boolean;
    order: number;
    isPreview: boolean;
    openerTabId: string;
  }[] = [];
  let serverActiveTabId = "";
  let serverLayoutMode = "split";

  const emit = (bytes: Uint8Array) => {
    const ab = toArrayBuffer(bytes);
    for (const cb of listeners) cb(ab);
  };

  const replyOk = (reqId: string, payload: Uint8Array) => {
    emit(encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload }));
  };

  const replyTabsState = (reqId: string) => {
    replyOk(
      reqId,
      toBinary(
        WorkspaceTabsStateSchema,
        create(WorkspaceTabsStateSchema, {
          tabs: serverTabs,
          activeTabId: serverActiveTabId,
          layoutMode: serverLayoutMode,
        })
      )
    );
  };

  const applyServerUpsert = (payload: Uint8Array) => {
    const body = fromBinary(UpsertWorkspaceTabRequestSchema, payload);
    if (body.layoutMode) serverLayoutMode = body.layoutMode;
    if (!body.tab || !body.tab.id) return;
    const idx = serverTabs.findIndex((t) => t.id === body.tab?.id);
    let nextOrder = serverTabs.length;
    if (idx >= 0) nextOrder = idx;
    const entry = {
      id: body.tab.id,
      kind: body.tab.kind,
      title: body.tab.title,
      targetId: body.tab.targetId,
      projectId: body.tab.projectId,
      sessionId: body.tab.sessionId,
      pinned: body.tab.pinned,
      order: nextOrder,
      isPreview: body.tab.isPreview,
      openerTabId: body.tab.openerTabId,
    };
    if (idx >= 0) {
      serverTabs[idx] = entry;
    } else {
      serverTabs.push(entry);
    }
    if (body.activate || !serverActiveTabId) serverActiveTabId = entry.id;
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
      let bootstrapTabs = [
        {
          id: "tab-diff-1",
          kind: "diff",
          title: "src/app.ts",
          targetId: "src/app.ts",
          pinned: false,
          order: 0,
          isPreview: true,
          openerTabId: "workspace-chat",
        },
      ];
      let activeTabId = "tab-diff-1";
      if (options?.bootstrapEmptyTabs) {
        bootstrapTabs = [];
        activeTabId = "";
      }
      replyOk(
        reqId,
        toBinary(
          BootstrapResponseSchema,
          create(BootstrapResponseSchema, {
            daemonEpoch: BigInt(4),
            workspaceLayoutMode: options?.bootstrapLayoutMode ?? "full",
            activeWorkspaceTabId: activeTabId,
            projects,
            workspaceTabs: bootstrapTabs,
          })
        )
      );
    },
    [ClefOp.WORKSPACE_TAB_UPSERT]: (reqId, payload) => {
      applyServerUpsert(payload);
      replyTabsState(reqId);
    },
    [ClefOp.WORKSPACE_TAB_CLOSE]: (reqId, payload) => {
      const body = fromBinary(CloseWorkspaceTabRequestSchema, payload);
      serverTabs = serverTabs.filter((t) => t.id !== body.tabId);
      if (serverActiveTabId === body.tabId) {
        serverActiveTabId = serverTabs[serverTabs.length - 1]?.id ?? "";
      }
      replyTabsState(reqId);
    },
    [ClefOp.WORKSPACE_TAB_SELECT]: (reqId, payload) => {
      const body = fromBinary(SelectWorkspaceTabRequestSchema, payload);
      if (body.tabId) serverActiveTabId = body.tabId;
      if (body.layoutMode) serverLayoutMode = body.layoutMode;
      replyTabsState(reqId);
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
                patch: "@@ -1,2 +1,4 @@\n-old\n+new",
              },
            ],
          })
        )
      );
    },
    [ClefOp.PROJECT_READ_FILE]: (reqId, payload) => {
      const body = fromBinary(ReadFileRequestSchema, payload);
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
    expect(promoted[1]?.pinned).toBe(true);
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
  it("hydrates workspaceLayoutMode, preview tabs, and openerTabId from BootstrapResponse", async () => {
    const { graph } = makeAdeTestHarness();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const st = graph.getState();
    expect(st.workspaceLayoutMode).toBe("full");
    expect(st.activeWorkspaceTabId).toBe("tab-diff-1");
    expect(st.workspaceTabs[0]?.isPreview).toBe(true);
    expect(st.workspaceTabs[0]?.openerTabId).toBe("workspace-chat");
    graph.dispose();
  });

  it("persists workspace tabs, opener-tree close focus, preview promotion, undo-close, and layout mode", async () => {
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
    expect(rpcs.some((r) => r.op === ClefOp.WORKSPACE_TAB_UPSERT)).toBe(true);
    graph.dispose();
  });

  it("handles ADE mode switching, pinned destinations cap, review rail-drawer, and worktree ops", async () => {
    const { graph } = makeAdeTestHarness();
    expect(ADE_MODE_REGISTRY.map((m) => m.id)).toEqual(["chat", "code"]);

    await graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "review" });
    expect(graph.getState().reviewRailOpen).toBe(true);
    expect(graph.getState().activeDestination).toBe("review");

    await graph.dispatcher.dispatch({ kind: "ade.setMode", mode: "chat" });
    expect(graph.getState().adeMode).toBe("chat");
    expect(graph.getState().reviewRailOpen).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "ade.setPinnedDestinations",
      destinations: ["home", "review", "home", "agents", "skills", "mcp", "settings"],
    });
    expect(graph.getState().pinnedDestinations.length).toBeLessThanOrEqual(MAX_PINNED_DESTINATIONS);
    expect(graph.getState().pinnedDestinations).toEqual([
      "home",
      "review",
      "agents",
      "skills",
      "mcp",
      "settings",
    ]);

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
      bootstrapLayoutMode: "split",
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "src/main.ts",
    });
    expect(rpcs.some((r) => r.op === ClefOp.PROJECT_READ_FILE)).toBe(true);
    expect(graph.getState().selectedFilePath).toBe("src/main.ts");
    expect(graph.getState().selectedFileContent).toContain('export const file = "src/main.ts"');
    expect(graph.getState().selectedFileLoading).toBe(false);
    expect(graph.getState().selectedFileError).toBeNull();

    await graph.dispatcher.dispatch({
      kind: "project.readFile",
      projectId: "proj-1",
      path: "missing.ts",
    });
    expect(graph.getState().selectedFileContent).toBeNull();
    expect(graph.getState().selectedFileLoading).toBe(false);
    expect(graph.getState().selectedFileError).toContain("file not found");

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

  it("syncs workbenchTab and sideChatOpen on workspaceTab.upsert/select in split mode and auto-fetches diffs on Review", async () => {
    const { graph, rpcs } = makeAdeTestHarness({
      bootstrapProjects: [
        { id: "proj-1", name: "core", dir: "/repo/core" },
        { id: "proj-2", name: "extra", dir: "/repo/extra" },
      ],
      bootstrapLayoutMode: "split",
    });
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-files", kind: "files", title: "Files", order: 0 },
      activate: true,
      layoutMode: "split",
    });
    expect(graph.getState().workbenchTab).toBe("files");
    expect(graph.getState().sideChatOpen).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-threads", kind: "threads", title: "Threads", order: 1 },
      activate: true,
      layoutMode: "split",
    });
    expect(graph.getState().workbenchTab).toBe("threads");
    expect(graph.getState().sideChatOpen).toBe(false);

    await graph.dispatcher.dispatch({
      kind: "workspaceTab.upsert",
      tab: { id: "tab-sidechat", kind: "sidechat", title: "Side Chat", order: 2 },
      activate: true,
      layoutMode: "split",
    });
    expect(graph.getState().workbenchTab).toBe("sidechat");
    expect(graph.getState().sideChatOpen).toBe(true);

    await graph.dispatcher.dispatch({ kind: "workspaceTab.select", tabId: "tab-files" });
    expect(graph.getState().workbenchTab).toBe("files");
    expect(graph.getState().sideChatOpen).toBe(false);

    await graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "review" });
    expect(rpcs.filter((r) => r.op === ClefOp.PROJECT_DIFF)).toHaveLength(2);
    expect(graph.getState().diffs.map((d) => d.path)).toEqual(["src/main.ts", "pkg/helper.ts"]);

    graph.dispose();
  });

  it("self-heals empty full bootstrap to chat, exits full on workbench toggle or last tab close, and routes single-rail destinations", async () => {
    const { graph } = makeAdeTestHarness({
      bootstrapLayoutMode: "full",
      bootstrapEmptyTabs: true,
    });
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

    await graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "automation" });
    expect(graph.getState().activeTab).toBe("automation");
    expect(graph.getState().activeDestination).toBe("automation");

    await graph.dispatcher.dispatch({ kind: "ade.selectDestination", destination: "market" });
    expect(graph.getState().activeTab).toBe("market");
    expect(graph.getState().activeDestination).toBe("market");

    await graph.dispatcher.dispatch({ kind: "nav.setTab", tab: "chat" });
    expect(graph.getState().activeDestination).toBe("home");

    graph.dispose();
  });
});
