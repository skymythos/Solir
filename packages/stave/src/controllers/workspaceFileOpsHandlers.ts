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
import type { StaveState } from "../state/store";
import { INITIAL_SELECTED_FILE_OPS_STATE } from "../state/workspaceOpsState";
import { runWithErrorToast, type ControllerContext } from "./types";
import {
  refreshGitStatusAndDiff,
  refreshProjectFilesQuiet,
  resolveWorkspaceSessionId,
} from "./workspaceOpsRefresh";

export type WorkspaceFileOpsHandlers = Pick<
  ParsedIntentRegistry,
  "file.save" | "file.createDir" | "file.renamePath" | "file.deletePath"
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

function applySavedFileState(
  ctx: ControllerContext,
  relPath: string,
  content: string,
  revision: string
): void {
  ctx.store.setState((s) => {
    const base: Partial<StaveState> = {
      selectedFileSaving: false,
      selectedFileConflict: null,
      selectedFileError: null,
    };
    if (!s.selectedFilePath || s.selectedFilePath === relPath) {
      return {
        ...base,
        selectedFilePath: relPath,
        selectedFileContent: content,
        selectedFileRevision: revision || null,
        selectedFileIsBinary: false,
        selectedFileRawBytes: null,
      };
    }
    return base;
  });
}

function handleFileSaveError(ctx: ControllerContext, err: unknown): void {
  const translator = createCodesTranslator(ctx.i18n);
  if (isRevisionConflictError(err)) {
    const msg = formatErrorForToast(err, translator, "File changed on disk");
    ctx.store.setState({ selectedFileSaving: false, selectedFileConflict: msg });
    ctx.showToast(msg);
    return;
  }
  const msg = formatErrorForToast(err, translator, "Failed to save file");
  ctx.store.setState({ selectedFileSaving: false, selectedFileError: msg });
  ctx.showToast(msg);
}

async function handleFileSave(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.save">
): Promise<void> {
  ctx.store.setState({
    selectedFileSaving: true,
    selectedFileConflict: null,
    selectedFileError: null,
  });
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_WRITE_FILE,
      reqSchema: WriteFileRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        relPath: intent.relPath,
        content: intent.content,
        expectedRevision: intent.expectedRevision ?? "",
      },
      resSchema: WriteFileResponseSchema,
    });
    applySavedFileState(ctx, intent.relPath, intent.content, res.revision);
    const sessionId = resolveWorkspaceSessionId(ctx.store.getState(), intent.projectId, undefined);
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  } catch (err) {
    handleFileSaveError(ctx, err);
  }
}

async function handleFileCreateDir(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.createDir">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create directory", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_CREATE_DIR,
      reqSchema: ProjectCreateDirRequestSchema,
      reqInit: { projectId: intent.projectId, relPath: intent.relPath },
      resSchema: ProjectPathMutationResponseSchema,
    });
    await refreshProjectFilesQuiet(ctx, intent.projectId);
    ctx.showToast(`Created folder "${res.relPath || intent.relPath}"`);
  });
}

function rewritePathOnRename(
  current: string | null,
  oldPath: string,
  newPath: string
): string | null {
  if (!current) return null;
  if (current === oldPath) return newPath;
  const prefix = `${oldPath}/`;
  if (current.startsWith(prefix)) {
    return `${newPath}/${current.slice(prefix.length)}`;
  }
  return current;
}

async function handleFileRenamePath(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.renamePath">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to rename path", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_RENAME_PATH,
      reqSchema: ProjectRenamePathRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        oldPath: intent.oldPath,
        newPath: intent.newPath,
      },
      resSchema: ProjectPathMutationResponseSchema,
    });
    const nextPath = res.relPath || intent.newPath;
    ctx.store.setState((s) => ({
      selectedFilePath: rewritePathOnRename(s.selectedFilePath, intent.oldPath, nextPath),
    }));
    await refreshProjectFilesQuiet(ctx, intent.projectId);
  });
}

function isPathAffectedByDelete(current: string | null, deletedPath: string): boolean {
  if (!current) return false;
  return current === deletedPath || current.startsWith(`${deletedPath}/`);
}

async function handleFileDeletePath(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"file.deletePath">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to delete path", async () => {
    await ctx.clef.call({
      op: ClefOp.PROJECT_DELETE_PATH,
      reqSchema: ProjectDeletePathRequestSchema,
      reqInit: { projectId: intent.projectId, relPath: intent.relPath },
      resSchema: ProjectPathMutationResponseSchema,
    });
    if (isPathAffectedByDelete(ctx.store.getState().selectedFilePath, intent.relPath)) {
      ctx.store.setState({
        selectedFilePath: null,
        selectedFileContent: null,
        ...INITIAL_SELECTED_FILE_OPS_STATE,
        selectedFileError: null,
      });
    }
    await refreshProjectFilesQuiet(ctx, intent.projectId);
  });
}

export function createWorkspaceFileOpsHandlers(ctx: ControllerContext): WorkspaceFileOpsHandlers {
  return {
    "file.save": (intent) => handleFileSave(ctx, intent),
    "file.createDir": (intent) => handleFileCreateDir(ctx, intent),
    "file.renamePath": (intent) => handleFileRenamePath(ctx, intent),
    "file.deletePath": (intent) => handleFileDeletePath(ctx, intent),
  };
}
