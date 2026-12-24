import type { FileDocument } from "../state/viewTypes";
import { documentWrite } from "../state/officeDocument";
import { refreshProjectFilesQuiet } from "./workspaceTree";
import {
  ClefOp,
  ProjectCreateDirRequestSchema,
  ProjectDeletePathRequestSchema,
  ProjectPathMutationResponseSchema,
  ProjectRenamePathRequestSchema,
  StatusCode,
  WriteFileRequestSchema,
  WriteFileResponseSchema,
} from "@solir/protocol";
import {
  createCodesTranslator,
  formatErrorForToast,
  isClefRpcError,
  type ClefRpcError,
} from "../clef/errors";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { selectedFile, protectedFile, completeEditable } from "../state/fileDocuments";
import { updateSessionView } from "../state/sessionView";
import type { SessionView } from "../state/viewTypes";
import { closeWorkspaceTabWithOpenerFocus } from "../state/workspaceTabs";
import { editDocument, finishRequest, patchDocument } from "./workspaceDocuments";
import { runWithErrorToast, type ControllerContext } from "./types";
import { refreshGitStatusAndDiff, resolveWorkspaceSessionId } from "./workspaceOpsRefresh";

export type WorkspaceFileOpsHandlers = Pick<
  ParsedIntentRegistry,
  "file.edit" | "file.save" | "file.createDir" | "file.renamePath" | "file.deletePath"
>;

function isClefRevisionConflict(err: ClefRpcError): boolean {
  if (err.reason === "REVISION_CONFLICT" || err.i18nKey === "err.conflict") return true;
  if (err.code === StatusCode.ABORTED) return true;
  return err.detail.toLowerCase().includes("revision");
}

function isRevisionConflictError(err: unknown): boolean {
  if (isClefRpcError(err)) return isClefRevisionConflict(err);
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return msg.includes("revision conflict") || msg.includes("revision mismatch");
  }
  return false;
}

async function handleFileSave(ctx: ControllerContext, intent: ParsedIntentByKind<"file.save">) {
  const state = ctx.store.getState();
  const file = selectedFile(state);
  const { projectId, relPath, content } = intent;
  if (!saveTarget(file, projectId, relPath)) return;
  const payload = documentWrite(file, content, intent.expectedRevision);
  if (!payload) return;
  const sessionId = resolveWorkspaceSessionId(state, projectId, undefined);
  const { sessionViewKey, activeWorkspaceTabId: tabId } = state;
  const id = globalThis.crypto.randomUUID();
  ctx.store.setState(
    patchDocument(state, tabId, {
      ...file,
      requestId: id,
      draft: content,
      saving: true,
      conflict: null,
      error: null,
    })
  );
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_WRITE_FILE,
      reqSchema: WriteFileRequestSchema,
      reqInit: {
        projectId,
        relPath,
        sessionId,
        ...payload,
        expectedRevision: intent.expectedRevision ?? "",
      },
      resSchema: WriteFileResponseSchema,
    });
    finishRequest(ctx, sessionViewKey, tabId, {
      id,
      apply: (doc) => {
        let draft = doc.draft;
        if (draft === content) draft = undefined;
        return {
          ...doc,
          saving: false,
          attribution: undefined,
          content,
          draft,
          revision: res.revision || null,
        };
      },
    });
    if (ctx.store.getState().sessionViewKey === sessionViewKey)
      await refreshGitStatusAndDiff(ctx, projectId, sessionId);
  } catch (err) {
    const conflict = isRevisionConflictError(err);
    const msg = formatErrorForToast(err, createCodesTranslator(ctx.i18n), "Failed to save file");
    finishRequest(ctx, sessionViewKey, tabId, {
      id,
      apply: (doc) => ({ ...doc, saving: false, conflict: (conflict && msg) || null }),
    });
    if (ctx.store.getState().sessionViewKey === sessionViewKey && !conflict) ctx.showToast(msg);
  }
}

async function handleFileCreateDir(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.createDir">
): Promise<void> {
  const key = ctx.store.getState().sessionViewKey;
  await runWithErrorToast(ctx, "Failed to create directory", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_CREATE_DIR,
      reqSchema: ProjectCreateDirRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId: resolveWorkspaceSessionId(ctx.store.getState(), intent.projectId, undefined),
        relPath: intent.relPath,
      },
      resSchema: ProjectPathMutationResponseSchema,
    });
    if (ctx.store.getState().sessionViewKey !== key) return;
    await refreshProjectFilesQuiet(ctx, intent.projectId);
    ctx.showToast(`Created folder "${res.relPath || intent.relPath}"`);
  });
}

function matchesPath(path: string | undefined, root: string): boolean {
  return path === root || Boolean(path?.startsWith(`${root}/`));
}

function renameDocuments(view: SessionView, oldPath: string, newPath: string) {
  const documents = new Map(view.documents);
  const workspaceTabs = view.workspaceTabs.map((tab) => {
    if (tab.kind !== "files" || !tab.targetId || !matchesPath(tab.targetId, oldPath)) return tab;
    const path = newPath + tab.targetId.slice(oldPath.length);
    const doc = documents.get(tab.id);
    if (doc) documents.set(tab.id, { ...doc, path });
    return { ...tab, targetId: path, title: path.split("/").at(-1) ?? path };
  });
  return { documents, workspaceTabs };
}

function removeDocuments(view: SessionView, path: string) {
  const documents = new Map(view.documents);
  let tabs = view.workspaceTabs;
  let active = view.activeWorkspaceTabId;
  for (const tab of view.workspaceTabs) {
    if (tab.kind !== "files" || !matchesPath(tab.targetId, path)) continue;
    if (protectedFile(view, tab.id)) continue;
    const result = closeWorkspaceTabWithOpenerFocus(tabs, active, tab.id);
    tabs = result.tabs;
    active = result.activeTabId ?? "";
    documents.delete(tab.id);
  }
  let workspaceLayoutMode = view.workspaceLayoutMode;
  if (!tabs.length) workspaceLayoutMode = "chat";
  return { documents, workspaceTabs: tabs, activeWorkspaceTabId: active, workspaceLayoutMode };
}

async function handleFileRenamePath(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.renamePath">
): Promise<void> {
  const key = ctx.store.getState().sessionViewKey;
  await runWithErrorToast(ctx, "Failed to rename path", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_RENAME_PATH,
      reqSchema: ProjectRenamePathRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId: resolveWorkspaceSessionId(ctx.store.getState(), intent.projectId, undefined),
        oldPath: intent.oldPath,
        newPath: intent.newPath,
      },
      resSchema: ProjectPathMutationResponseSchema,
    });
    const nextPath = res.relPath || intent.newPath;
    updateSessionView(ctx.store, key, (view) => renameDocuments(view, intent.oldPath, nextPath));
    if (ctx.store.getState().sessionViewKey !== key) return;
    await refreshProjectFilesQuiet(ctx, intent.projectId);
  });
}

async function handleFileDeletePath(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.deletePath">
): Promise<void> {
  const state = ctx.store.getState();
  if (
    state.workspaceTabs.some(
      (tab) => matchesPath(tab.targetId, intent.relPath) && protectedFile(state, tab.id)
    )
  ) {
    ctx.showToast(ctx.i18n.t("web:files.finishEditing"));
    return;
  }
  await runWithErrorToast(ctx, "Failed to delete path", async () => {
    await ctx.clef.call({
      op: ClefOp.PROJECT_DELETE_PATH,
      reqSchema: ProjectDeletePathRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId: resolveWorkspaceSessionId(ctx.store.getState(), intent.projectId, undefined),
        relPath: intent.relPath,
      },
      resSchema: ProjectPathMutationResponseSchema,
    });
    updateSessionView(ctx.store, state.sessionViewKey, (view) =>
      removeDocuments(view, intent.relPath)
    );
    if (ctx.store.getState().sessionViewKey !== state.sessionViewKey) return;
    await refreshProjectFilesQuiet(ctx, intent.projectId);
  });
}

export function createWorkspaceFileOpsHandlers(ctx: ControllerContext): WorkspaceFileOpsHandlers {
  return {
    "file.edit": (intent) => editDocument(ctx, intent),
    "file.save": (intent) => handleFileSave(ctx, intent),
    "file.createDir": (intent) => handleFileCreateDir(ctx, intent),
    "file.renamePath": (intent) => handleFileRenamePath(ctx, intent),
    "file.deletePath": (intent) => handleFileDeletePath(ctx, intent),
  };
}

function saveTarget(file: FileDocument, pid: string, path: string) {
  return file.projectId === pid && file.path === path && !file.saving && completeEditable(file);
}
