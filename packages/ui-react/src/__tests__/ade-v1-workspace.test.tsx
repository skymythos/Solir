import { describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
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
  ProjectDiffResponseSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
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
    [ClefOp.SESSION_SEND]: (_reqId, payload) => {
      sentPrompts.push(new TextDecoder().decode(payload));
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
            threads: [
              {
                id: "th-1",
                title: "Audit sandbox paths",
                status: "running",
                branch: "solir/audit",
                added: 12,
                deleted: 3,
              },
            ],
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
  return { graph, sentPrompts };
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
});
