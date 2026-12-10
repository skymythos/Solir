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
  ProjectDiffResponseSchema,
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

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        if (req.op === ClefOp.SESSION_BOOTSTRAP) {
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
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
              ),
            })
          );
          continue;
        }
        if (req.op === ClefOp.SESSION_SEND) {
          sentPrompts.push(new TextDecoder().decode(req.payload));
          continue;
        }
        if (req.op === ClefOp.WORKTREE_LIST) {
          const body = fromBinary(WorktreeListRequestSchema, req.payload);
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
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
              ),
            })
          );
          continue;
        }
        if (req.op === ClefOp.WORKTREE_CREATE) {
          const body = fromBinary(WorktreeCreateRequestSchema, req.payload);
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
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
              ),
            })
          );
          continue;
        }
        if (req.op === ClefOp.PROJECT_DIFF) {
          emit(
            encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, {
              reqId: req.reqId,
              ok: true,
              payload: toBinary(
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
                  ],
                })
              ),
            })
          );
        }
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

describe("ADE v1 Workspace UI (D1-B, D3-B, D4-A, Rich Diff, Shortcuts)", () => {
  it("switches Chat/Code modes, morphs sidebar into Review rail-drawer, and renders D4-A project tree", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-code-mode-tree")).toBeTruthy();
    expect(view.getByTestId("solir-project-tree-proj-core")).toBeTruthy();
    expect(view.getByTestId("solir-session-approval-sess-1")).toBeTruthy();
    expect(view.getByTestId("solir-worktree-chip-proj-core")).toBeTruthy();

    fireEvent.click(view.getByTestId("solir-mode-chat"));
    await waitFor(() => {
      expect(view.getByTestId("solir-chat-mode-list")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("solir-mode-code"));
    fireEvent.click(view.getByTestId("solir-dest-review"));
    await waitFor(() => {
      expect(view.getByTestId("solir-review-rail-drawer")).toBeTruthy();
      expect(view.getByTestId("solir-review-icon-rail")).toBeTruthy();
      expect(view.container.textContent).toContain("Allow npm registry egress");
    });

    cleanup();
    graph.dispose();
  });

  it("cycles chat | split | full layout, promotes preview tabs, and renders FullModeCompactComposer", async () => {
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
      layoutMode: "full",
    });

    const view = render(
      <StaveProvider graph={graph}>
        <SolirWorkspace />
      </StaveProvider>
    );

    expect(view.getByTestId("solir-full-workbench")).toBeTruthy();
    expect(view.getByTestId("solir-workspace-tab-workspace-chat")).toBeTruthy();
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

    cleanup();
    graph.dispose();
  });

  it("renders RichDiffView unified hunks with add/del/hunk line classification", async () => {
    const { graph } = makeAdeUiTestGraph();
    await graph.dispatcher.dispatch({
      kind: "project.refreshDiff",
      projectId: "proj-core",
    });
    const view = render(
      <StaveProvider graph={graph}>
        <RichDiffView />
      </StaveProvider>
    );
    expect(view.getByTestId("solir-rich-diff-view")).toBeTruthy();
    expect(view.getByTestId("solir-diff-card-src/index.ts")).toBeTruthy();
    expect(view.container.querySelectorAll('[data-diff-line="hunk"]').length).toBe(1);
    expect(view.container.querySelectorAll('[data-diff-line="add"]').length).toBe(2);
    expect(view.container.querySelectorAll('[data-diff-line="del"]').length).toBe(1);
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
