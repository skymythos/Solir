import { afterEach, describe, expect, it, onTestFinished } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Capabilities, LinkModule, NativeModules } from "@solir/native-spec";
import {
  BootstrapResponseSchema,
  ClefOp,
  DetectHostAppsResponseSchema,
  FRAME_KIND,
  ListFilesResponseSchema,
  ListThreadsResponseSchema,
  ProjectDiffResponseSchema,
  ReadFileResponseSchema,
  RpcRequestSchema,
  RpcResponseSchema,
  SessionSearchRequestSchema,
  SessionSearchResponseSchema,
  StorageCleanupRunRequestSchema,
  StorageCleanupRunResponseSchema,
  StorageCleanupScanResponseSchema,
  create,
  decodeBinaryFramesChunked,
  decodeProtoFrame,
  encodeProtoFrame,
  fromBinary,
  toArrayBuffer,
  toBinary,
  type RpcRequest,
  type StorageCleanupRunRequest,
} from "@solir/protocol";
import { createObjectGraph } from "@solir/stave";
import { SpotlightCommandDialog } from "../components/dialogs/SpotlightCommandDialog";
import { ArchiveSettingsSection } from "../components/settings/ArchiveSettingsSection";
import { SettingsPage } from "../components/settings/SettingsPage";
import { OpenInHostMenu } from "../components/OpenInHostMenu";
import { WorkbenchFileViewer } from "../components/workbench/WorkbenchFileViewer";
import { WorkspaceTabStrip } from "../components/workbench/WorkspaceTabStrip";
import { ProjectTasksOverviewPanel } from "../components/workspace/ProjectTasksOverviewPanel";
import { StaveProvider } from "../primitives/StaveContext";

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof globalThis.PointerEvent === "undefined") {
  globalThis.PointerEvent = MouseEvent as unknown as typeof PointerEvent;
}

afterEach(cleanup);

interface OpenInHostCall {
  readonly path: string;
  readonly app?: string;
}

function makeWave2dGraph() {
  const listeners = new Set<(buf: ArrayBuffer) => void>();
  const openInHostCalls: OpenInHostCall[] = [];
  const searchQueries: string[] = [];
  const cleanupRunCalls: StorageCleanupRunRequest[] = [];
  const sentChatPrompts: string[] = [];
  let detectHostAppsCalls = 0;
  let cleanupScanCalls = 0;

  const currentTabs = [
    { id: "tab-pin-1", kind: "diff", title: "Pinned Diff", pinned: true, order: 0 },
    { id: "tab-pin-2", kind: "files", title: "Pinned Files", pinned: true, order: 1 },
    { id: "tab-a", kind: "terminal", title: "Terminal A", pinned: false, order: 2 },
    { id: "tab-b", kind: "browser", title: "Browser B", pinned: false, order: 3 },
    { id: "tab-c", kind: "threads", title: "Threads C", pinned: false, order: 4 },
  ];

  const emitResponse = (reqId: string, payload: Uint8Array) => {
    const ab = toArrayBuffer(
      encodeProtoFrame(FRAME_KIND.RPC_RES, RpcResponseSchema, { reqId, ok: true, payload })
    );
    for (const cb of listeners) cb(ab);
  };

  const rpcHandlers: Readonly<Record<number, (req: RpcRequest) => Uint8Array>> = {
    [ClefOp.SESSION_BOOTSTRAP]: () =>
      toBinary(
        BootstrapResponseSchema,
        create(BootstrapResponseSchema, {
          daemonEpoch: 1n,
          daemonPublicKeyHex: "aa",
          projects: [
            {
              id: "proj-1",
              name: "Solir Core",
              dir: "/Users/dev/solir",
              branch: "main",
              coordinatorTool: "claude",
              isGitRepo: true,
              mainSessionId: "sess-1",
            },
            {
              id: "proj-2",
              name: "Mobile App",
              dir: "/Users/dev/mobile",
              branch: "develop",
              coordinatorTool: "codex",
              isGitRepo: true,
            },
          ],
          sessions: [
            {
              id: "sess-1",
              title: "Refactor Auth Middleware",
              projectId: "proj-1",
              toolId: "claude",
              branch: "main",
              updatedAt: "2026-12-14T10:00:00Z",
            },
            {
              id: "sess-2",
              title: "Fix Storage Cleanup",
              projectId: "proj-1",
              toolId: "codex",
              branch: "feat/cleanup",
              updatedAt: "2026-12-14T11:00:00Z",
            },
          ],
          automations: [
            {
              id: "auto-1",
              name: "Nightly Security Audit",
              toolId: "claude",
              prompt: "Run security audit",
              schedule: "0 2 * * *",
              enabled: true,
            },
          ],
          sandbox: {
            rootPath: "/Users/dev/.solir",
            activeProfileId: "prof-default",
            profiles: [
              {
                id: "prof-default",
                name: "Personal Account",
                homePath: "/Users/dev/.solir/default",
              },
              {
                id: "prof-work",
                name: "Work Backup",
                homePath: "/Users/dev/.solir/work",
                emailHint: "dev@company.com",
              },
            ],
          },
        })
      ),
    [ClefOp.PROJECT_READ_FILE]: () =>
      toBinary(
        ReadFileResponseSchema,
        create(ReadFileResponseSchema, {
          relPath: "src/auth.ts",
          revision: "r1",
          content: "export const enabled=true;",
        })
      ),
    [ClefOp.PROJECT_LIST_FILES]: () =>
      toBinary(
        ListFilesResponseSchema,
        create(ListFilesResponseSchema, {
          files: [
            { path: "src/auth.ts", name: "auth.ts", isDir: false, size: 1200n, language: "ts" },
            { path: "src/router.ts", name: "router.ts", isDir: false, size: 800n, language: "ts" },
          ],
        })
      ),
    [ClefOp.PROJECT_DIFF]: () =>
      toBinary(ProjectDiffResponseSchema, create(ProjectDiffResponseSchema, { files: [] })),
    [ClefOp.PROJECT_LIST_THREADS]: () =>
      toBinary(ListThreadsResponseSchema, create(ListThreadsResponseSchema, { threads: [] })),
    [ClefOp.SESSION_SEARCH]: (req) => {
      const parsed = fromBinary(SessionSearchRequestSchema, req.payload);
      searchQueries.push(parsed.query);
      return toBinary(
        SessionSearchResponseSchema,
        create(SessionSearchResponseSchema, {
          hits: [
            {
              sessionId: "sess-vault-9",
              title: "Vault Zstd Compaction Notes",
              cli: "claude",
              snippet: `Matched "${parsed.query}" inside encrypted transcript`,
              updatedAtUnix: 1765710000n,
            },
          ],
        })
      );
    },
    [ClefOp.SESSION_SEND]: () => {
      sentChatPrompts.push("sent");
      return new Uint8Array();
    },
    [ClefOp.TOOLS_DETECT_HOST_APPS]: () => {
      detectHostAppsCalls += 1;
      return toBinary(
        DetectHostAppsResponseSchema,
        create(DetectHostAppsResponseSchema, {
          discoveryGranted: true,
          apps: [
            {
              id: "cursor",
              name: "Cursor",
              category: "editor",
              appPath: "/Applications/Cursor.app",
              installed: true,
            },
            {
              id: "vscode",
              name: "VS Code",
              category: "editor",
              appPath: "/Applications/Visual Studio Code.app",
              installed: true,
            },
            {
              id: "zed",
              name: "Zed",
              category: "editor",
              appPath: "",
              installed: false,
            },
          ],
        })
      );
    },
    [ClefOp.STORAGE_CLEANUP_SCAN]: () => {
      cleanupScanCalls += 1;
      return toBinary(
        StorageCleanupScanResponseSchema,
        create(StorageCleanupScanResponseSchema, {
          totalBytes: 157_286_400n,
          categories: [
            {
              id: "tmp_cache",
              label: "Temporary Cache",
              bytes: 52_428_800n,
              itemCount: 14,
              safeDefault: true,
            },
            {
              id: "orphan_blobs",
              label: "Orphaned Attachments",
              bytes: 20_971_520n,
              itemCount: 4,
              safeDefault: true,
            },
            {
              id: "archived_logs",
              label: "Archived Transcripts",
              bytes: 83_886_080n,
              itemCount: 9,
              safeDefault: false,
            },
          ],
        })
      );
    },
    [ClefOp.STORAGE_CLEANUP_RUN]: (req) => {
      const parsed = fromBinary(StorageCleanupRunRequestSchema, req.payload);
      cleanupRunCalls.push(parsed);
      return toBinary(
        StorageCleanupRunResponseSchema,
        create(StorageCleanupRunResponseSchema, {
          bytesFreed: 73_400_320n,
          itemsRemoved: 18,
          sessionsArchived: 5,
          indexRebuilt: parsed.rebuildSearchIndex,
          warnings: [],
        })
      );
    },
  };

  const link: LinkModule = {
    async send(frame: ArrayBuffer) {
      const { frames } = decodeBinaryFramesChunked(new Uint8Array(frame));
      for (const f of frames) {
        if (f.kind !== FRAME_KIND.RPC_REQ) continue;
        const req = decodeProtoFrame(RpcRequestSchema, f);
        const handler = rpcHandlers[req.op];
        if (handler) emitResponse(req.reqId, handler(req));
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
          signatureHex: "sig-ok",
          actor: "test",
        };
      },
    },
    desktop: {
      file: {
        async pickDirectory() {
          return null;
        },
        async openInHost(path: string, app?: string) {
          openInHostCalls.push({ path, app });
        },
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

  return {
    graph: createObjectGraph({ native, capabilities }),
    openInHostCalls,
    searchQueries,
    currentTabs,
    cleanupRunCalls,
    sentChatPrompts,
    getDetectHostAppsCalls: () => detectHostAppsCalls,
    getCleanupScanCalls: () => cleanupScanCalls,
  };
}

async function bootstrapWithHostApps(h: ReturnType<typeof makeWave2dGraph>) {
  await act(async () => {
    await h.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    await h.graph.dispatcher.dispatch({ kind: "tools.detectHostApps" });
  });
}

async function renderSpotlight() {
  const h = makeWave2dGraph();
  onTestFinished(() => h.graph.dispose());
  await bootstrapWithHostApps(h);
  render(
    <StaveProvider graph={h.graph}>
      <SpotlightCommandDialog />
    </StaveProvider>
  );

  const open = async () => {
    await act(async () => {
      await h.graph.dispatcher.dispatch({ kind: "ui.setSpotlight", open: true });
    });
    return screen.getByRole<HTMLInputElement>("textbox");
  };
  return { ...h, open };
}

describe("Wave 2D Productivity UI Track", () => {
  it("searches the Vault in Cmd+K and ignores Enter during IME composition", async () => {
    const h = await renderSpotlight();
    const input = await h.open();
    fireEvent.change(input, { target: { value: "cursor" } });

    await waitFor(() => {
      expect(h.searchQueries).toContain("cursor");
      expect(screen.getByTestId("solir-spotlight-item-host-cursor")).toBeTruthy();
      expect(screen.getByTestId("solir-spotlight-group-vault")).toBeTruthy();
    });

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(h.openInHostCalls).toHaveLength(0);
    expect(h.graph.getState().spotlightOpen).toBe(true);

    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => {
      expect(h.graph.getState().spotlightOpen).toBe(false);
      expect(h.openInHostCalls).toEqual([{ path: "/Users/dev/solir", app: "cursor" }]);
    });

    const reopened = await h.open();
    expect(reopened.value).toBe("");
    expect(screen.queryByTestId("solir-spotlight-group-vault")).toBeNull();
  });

  it("navigates fuzzy Cmd+K results with arrow keys and opens storage settings", async () => {
    const h = await renderSpotlight();
    const input = await h.open();
    fireEvent.change(input, { target: { value: "storage cleanup" } });
    await waitFor(() => {
      expect(
        screen.getByTestId("solir-spotlight-item-setting-archive-storage-cleanup")
      ).toBeTruthy();
    });

    const selection = screen.getByRole("button", { pressed: true });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selection.getAttribute("aria-pressed")).toBe("false");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(selection.getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(h.graph.getState().activeTab).toBe("settings");
      expect(h.graph.getState().settingsSection).toBe("archive");
    });
  });

  it("returns from settings to chat with an unsent Cmd+K prompt for the active agent", async () => {
    const h = await renderSpotlight();
    await act(async () => {
      await h.graph.dispatcher.dispatch({ kind: "nav.setSettingsSection", section: "archive" });
    });
    const askInput = await h.open();
    fireEvent.change(askInput, { target: { value: "explain quantum error correction" } });
    fireEvent.click(screen.getByTestId("solir-spotlight-item-ask-active-agent"));

    await waitFor(() => {
      expect(h.graph.getState().activeTab).toBe("chat");
      expect(h.graph.getState().composerDraft).toContain("explain quantum error correction");
      expect(h.sentChatPrompts).toHaveLength(0);
    });
  });

  it("opens Multi-IDE OpenInHostMenu, detects apps on demand, and dispatches workspace.openInHost with app id", async () => {
    const h = makeWave2dGraph();
    await act(async () => {
      await h.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={h.graph}>
        <OpenInHostMenu targetPath="/Users/dev/solir/src/auth.ts" />
      </StaveProvider>
    );

    const trigger = screen.getByTestId("solir-open-in-host-trigger");
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });

    await waitFor(() => {
      expect(h.getDetectHostAppsCalls()).toBe(1);
      expect(screen.getByTestId("solir-open-in-app-cursor")).toBeTruthy();
      expect(screen.getByTestId("solir-open-in-app-vscode")).toBeTruthy();
      expect(screen.queryByTestId("solir-open-in-app-zed")).toBeNull();
      expect(screen.getByTestId("solir-open-in-default")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("solir-open-in-app-cursor"));

    await waitFor(() => {
      expect(h.openInHostCalls).toEqual([{ path: "/Users/dev/solir/src/auth.ts", app: "cursor" }]);
    });

    h.graph.dispose();
  });

  it("mounts OpenInHostMenu in WorkbenchFileViewer and ProjectTasksOverviewPanel", async () => {
    const h = makeWave2dGraph();
    await bootstrapWithHostApps(h);
    const project = h.graph.getState().projects[0];
    expect(project).toBeTruthy();
    if (!project) return;

    await h.graph.dispatcher.dispatch({
      kind: "project.readFile",
      path: "src/auth.ts",
      projectId: project.id,
    });
    render(
      <StaveProvider graph={h.graph}>
        <WorkbenchFileViewer />
        <ProjectTasksOverviewPanel project={project} />
      </StaveProvider>
    );

    expect(screen.getByTestId("solir-file-open-in-host-btn")).toBeTruthy();
    expect(screen.getByTestId("solir-project-open-in-host-btn")).toBeTruthy();
    h.graph.dispose();
  });

  it("reorders WorkspaceTabStrip via HTML5 drag-drop and Alt+Shift keyboard while preserving pinned tabs first", async () => {
    const h = makeWave2dGraph();
    await act(async () => {
      await h.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
      for (const tab of h.currentTabs)
        await h.graph.dispatcher.dispatch({ kind: "workspaceTab.upsert", tab });
    });

    render(
      <StaveProvider graph={h.graph}>
        <WorkspaceTabStrip />
      </StaveProvider>
    );

    const tabC = screen.getByTestId("solir-workspace-tab-tab-c");
    const tabA = screen.getByTestId("solir-workspace-tab-tab-a");
    const tabPin1 = screen.getByTestId("solir-workspace-tab-tab-pin-1");

    fireEvent.dragStart(tabC);
    fireEvent.dragOver(tabA);
    fireEvent.drop(tabA);

    await waitFor(() => {
      expect(h.graph.getState().workspaceTabs.map((tab) => tab.id)).toEqual([
        "tab-pin-1",
        "tab-pin-2",
        "tab-c",
        "tab-a",
        "tab-b",
      ]);
    });

    const tabB = screen.getByTestId("solir-workspace-tab-tab-b");
    fireEvent.dragStart(tabB);
    fireEvent.dragOver(tabPin1);
    fireEvent.drop(tabPin1);

    await waitFor(() => {
      expect(h.graph.getState().workspaceTabs.map((tab) => tab.id)).toEqual([
        "tab-pin-1",
        "tab-pin-2",
        "tab-b",
        "tab-c",
        "tab-a",
      ]);
    });

    const pin2 = screen.getByTestId("solir-workspace-tab-tab-pin-2");
    fireEvent.keyDown(pin2, { key: "ArrowLeft", altKey: true, shiftKey: true });

    await waitFor(() => {
      expect(h.graph.getState().workspaceTabs.map((tab) => tab.id)).toEqual([
        "tab-pin-2",
        "tab-pin-1",
        "tab-b",
        "tab-c",
        "tab-a",
      ]);
    });

    h.graph.dispose();
  });

  it("filters SettingsPage sidebar and jumps to matching settings sections cleanly", async () => {
    const h = makeWave2dGraph();
    await act(async () => {
      await h.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={h.graph}>
        <SettingsPage />
      </StaveProvider>
    );

    const searchInput = screen.getByTestId("solir-settings-search-input");
    fireEvent.change(searchInput, { target: { value: "storage" } });

    const hit = screen.getByTestId("solir-settings-search-hit-archive-storage-cleanup");
    fireEvent.click(hit);

    await waitFor(() => {
      expect(h.graph.getState().settingsSection).toBe("archive");
      expect(screen.getByTestId("solir-storage-cleanup-card")).toBeTruthy();
    });

    fireEvent.change(searchInput, { target: { value: "ssh" } });
    fireEvent.click(screen.getByTestId("solir-settings-search-hit-p2p-ssh-remotes"));

    await waitFor(() => {
      expect(h.graph.getState().settingsSection).toBe("p2p");
    });

    h.graph.dispose();
  });

  it("scans storage in StorageCleanupCard, pre-selects safeDefault categories, and runs selective cleanup", async () => {
    const h = makeWave2dGraph();
    await act(async () => {
      await h.graph.dispatcher.dispatch({ kind: "session.bootstrap" });
    });

    render(
      <StaveProvider graph={h.graph}>
        <ArchiveSettingsSection />
      </StaveProvider>
    );

    fireEvent.click(screen.getByTestId("solir-storage-scan-btn"));

    await waitFor(() => {
      expect(h.getCleanupScanCalls()).toBe(1);
      expect(screen.getByTestId("solir-storage-total-bytes").textContent).toBe("150.0 MB");
    });

    const tmpCheckbox = screen.getByLabelText("Temporary Cache") as HTMLInputElement;
    const orphanCheckbox = screen.getByLabelText("Orphaned Attachments") as HTMLInputElement;
    const archivedCheckbox = screen.getByLabelText("Archived Transcripts") as HTMLInputElement;

    expect(tmpCheckbox.checked).toBe(true);
    expect(orphanCheckbox.checked).toBe(true);
    expect(archivedCheckbox.checked).toBe(false);

    fireEvent.click(orphanCheckbox);
    expect(orphanCheckbox.checked).toBe(false);

    fireEvent.click(screen.getByTestId("solir-storage-compact-switch"));
    fireEvent.click(screen.getByTestId("solir-storage-rebuild-switch"));
    fireEvent.click(screen.getByTestId("solir-storage-clean-btn"));

    await waitFor(() => {
      expect(h.cleanupRunCalls).toHaveLength(1);
      expect(h.cleanupRunCalls[0]?.categoryIds).toEqual(["tmp_cache"]);
      expect(h.cleanupRunCalls[0]?.compactColdSessions).toBe(true);
      expect(h.cleanupRunCalls[0]?.rebuildSearchIndex).toBe(true);
      expect(screen.getByTestId("solir-storage-cleanup-result")).toBeTruthy();
      expect(screen.getByText(/70\.0 MB/)).toBeTruthy();
      expect(screen.getByText(/Full-text search index rebuilt/)).toBeTruthy();
    });

    h.graph.dispose();
  });
});
