import {
  ClefOp,
  DeleteProjectArtifactRequestSchema,
  ListProjectArtifactsRequestSchema,
  ListProjectArtifactsResponseSchema,
  ReadFileRequestSchema,
  ReadFileResponseSchema,
  ReadProjectArtifactRequestSchema,
  ReadProjectArtifactResponseSchema,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents";
import type { StaveState } from "../state/store";
import { INITIAL_SELECTED_FILE_OPS_STATE } from "../state/workspaceOpsState";
import { formatKnowledgeError, mapArtifact } from "./projectMemoryHelpers";
import { runWithErrorToast, type ControllerContext } from "./types";

export async function loadProjectArtifacts(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.loadArtifacts">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load project artifacts", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACTS_LIST,
      reqSchema: ListProjectArtifactsRequestSchema,
      reqInit: { projectId: intent.projectId },
      resSchema: ListProjectArtifactsResponseSchema,
    });
    ctx.store.setState((s) => ({
      projectArtifactsByProjectId: {
        ...s.projectArtifactsByProjectId,
        [intent.projectId]: res.artifacts.map(mapArtifact),
      },
    }));
  });
}

export async function readProjectArtifact(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.readArtifact">
): Promise<void> {
  ctx.store.setState({
    selectedArtifactPath: intent.path,
    selectedArtifactContent: null,
    selectedArtifactMediaType: null,
    selectedArtifactTruncated: false,
    selectedArtifactLoading: true,
    selectedArtifactError: null,
  });

  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACT_READ,
      reqSchema: ReadProjectArtifactRequestSchema,
      reqInit: { projectId: intent.projectId, path: intent.path },
      resSchema: ReadProjectArtifactResponseSchema,
    });
    if (ctx.store.getState().selectedArtifactPath !== intent.path) return;
    ctx.store.setState({
      selectedArtifactPath: res.artifact?.path ?? intent.path,
      selectedArtifactContent: res.content,
      selectedArtifactMediaType: res.artifact?.mediaType ?? null,
      selectedArtifactTruncated: res.truncated,
      selectedArtifactLoading: false,
      selectedArtifactError: null,
    });
  } catch (err) {
    if (ctx.store.getState().selectedArtifactPath !== intent.path) return;
    ctx.store.setState({
      selectedArtifactContent: null,
      selectedArtifactLoading: false,
      selectedArtifactError: formatKnowledgeError(err, "Failed to read artifact"),
    });
  }
}

function nextSelectedPathAfterDelete(current: string | null, deletedPath: string): string | null {
  if (current === deletedPath) return null;
  return current;
}

function clearIfDeleted<T>(
  currentSelected: string | null,
  deletedPath: string,
  value: T | null
): T | null {
  if (currentSelected === deletedPath) return null;
  return value;
}

export async function deleteProjectArtifact(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.deleteArtifact">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to delete artifact", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACT_DELETE,
      reqSchema: DeleteProjectArtifactRequestSchema,
      reqInit: { projectId: intent.projectId, path: intent.path },
      resSchema: ListProjectArtifactsResponseSchema,
    });
    ctx.store.setState((s) => ({
      projectArtifactsByProjectId: {
        ...s.projectArtifactsByProjectId,
        [intent.projectId]: res.artifacts.map(mapArtifact),
      },
      selectedArtifactPath: nextSelectedPathAfterDelete(s.selectedArtifactPath, intent.path),
      selectedArtifactContent: clearIfDeleted(
        s.selectedArtifactPath,
        intent.path,
        s.selectedArtifactContent
      ),
      selectedArtifactMediaType: clearIfDeleted(
        s.selectedArtifactPath,
        intent.path,
        s.selectedArtifactMediaType
      ),
    }));
  });
}

export function resetArtifactSelectionPatch(): Partial<StaveState> {
  return {
    selectedArtifactPath: null,
    selectedArtifactContent: null,
    selectedArtifactMediaType: null,
    selectedArtifactTruncated: false,
    selectedArtifactLoading: false,
    selectedArtifactError: null,
  };
}

export function clearSelectedArtifact(ctx: ControllerContext): void {
  ctx.store.setState(resetArtifactSelectionPatch());
}

function resolveReadProjectId(state: StaveState, explicitId: string | undefined): string {
  if (explicitId) return explicitId;
  if (state.activeProjectId) return state.activeProjectId;
  return state.projects[0]?.id ?? "";
}

function extractRawBytes(bytes: Uint8Array): Uint8Array | null {
  if (bytes.byteLength === 0) return null;
  return new Uint8Array(bytes);
}

export async function readProjectFile(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.readFile">
): Promise<void> {
  const projectId = resolveReadProjectId(ctx.store.getState(), intent.projectId);
  const highlightLine = intent.line ?? null;
  if (!projectId) {
    ctx.store.setState({
      selectedFilePath: intent.path,
      selectedFileContent: null,
      ...INITIAL_SELECTED_FILE_OPS_STATE,
      selectedFileHighlightLine: highlightLine,
      selectedFileLoading: false,
      selectedFileError: "No active project selected",
    });
    return;
  }
  ctx.store.setState({
    selectedFilePath: intent.path,
    selectedFileContent: null,
    ...INITIAL_SELECTED_FILE_OPS_STATE,
    selectedFileHighlightLine: highlightLine,
    selectedFileLoading: true,
    selectedFileError: null,
  });
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_READ_FILE,
      reqSchema: ReadFileRequestSchema,
      reqInit: { projectId, relPath: intent.path },
      resSchema: ReadFileResponseSchema,
    });
    if (ctx.store.getState().selectedFilePath !== intent.path) return;
    ctx.store.setState({
      selectedFilePath: res.relPath || intent.path,
      selectedFileContent: res.content,
      selectedFileRevision: res.revision || null,
      selectedFileMediaType: res.mediaType || null,
      selectedFileIsBinary: res.isBinary,
      selectedFileRawBytes: extractRawBytes(res.rawBytes),
      selectedFileSaving: false,
      selectedFileConflict: null,
      selectedFileLoading: false,
      selectedFileError: null,
    });
  } catch (err) {
    if (ctx.store.getState().selectedFilePath !== intent.path) return;
    ctx.store.setState({
      selectedFileContent: null,
      ...INITIAL_SELECTED_FILE_OPS_STATE,
      selectedFileLoading: false,
      selectedFileError: formatKnowledgeError(err, "Failed to read file"),
    });
  }
}
