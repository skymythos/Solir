import { vi } from "vite-plus/test";
import { createStaveStore } from "../state/store";
import { type FileDocument, EMPTY_FILE } from "../types/fileDocument";
import { fileTab, openDocument } from "../state/fileDocuments";
import type { ControllerContext } from "../controllers/types";
import { type ClefOp, PluginEntrySchema, create } from "@solir/protocol";
import { mapPluginEntry } from "../clef/extensibilityMappers";

export function testDataViewer() {
  return mapPluginEntry(
    create(PluginEntrySchema, {
      id: "test",
      name: "Data",
      installed: true,
      enabled: true,
      signatureVerified: true,
      viewers: [{ id: "json", key: "tree", title: "Tree", format: "json", extensions: [".json"] }],
    })
  );
}

type ToolCall = { op: ClefOp; reqInit: Record<string, unknown> };

export function workbenchTest(file: string) {
  const store = createStaveStore({
    supportsNativeLiquidGlass: false,
    supportsLocalPty: true,
    supportsFilePicker: true,
    supportsP2PDirect: false,
    supportsSystemKeychain: false,
    prefersReducedTransparency: false,
    prefersReducedMotion: false,
    viewportClass: "wide",
  });
  store.setState({
    activeProjectId: "project",
    activeSessionId: "copy",
    connected: true,
    projects: [
      {
        id: "project",
        name: "Workbench",
        dir: "/work/source",
        coordinatorCli: "codex",
        branch: "main",
        isGitRepo: true,
        archived: false,
        mainSessionId: "main",
      },
    ],
    sessions: [
      {
        id: "copy",
        title: "copy",
        projectId: "project",
        cli: "codex",
        permissionMode: "standard",
        epoch: 1,
        lastSeq: 0,
        eventCount: 0,
        pendingApproval: false,
        updatedAt: "",
        worktreePath: "/work/copy",
        baselineRevision: "base",
        branch: "work",
      },
    ],
  });
  function visit(path: string, patch: Partial<FileDocument> = {}) {
    const state = store.getState();
    const tab = fileTab(state, "project", path);
    store.setState(
      openDocument(state, tab, {
        ...EMPTY_FILE,
        projectId: "project",
        path,
        requestId: crypto.randomUUID(),
        content: "answer()",
        revision: "v1",
        ...patch,
      })
    );
  }
  visit(file);
  const call = vi.fn<(spec: ToolCall) => Promise<unknown>>();
  const ctx = { store, clef: { call } } as unknown as ControllerContext;
  return { store, ctx, visit, call };
}
