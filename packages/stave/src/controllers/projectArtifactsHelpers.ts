import {
  ClefOp,
  DeleteProjectArtifactRequestSchema,
  ListProjectArtifactsRequestSchema,
  ListProjectArtifactsResponseSchema,
  ReadProjectArtifactRequestSchema,
  ReadProjectArtifactResponseSchema,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { formatKnowledgeError, mapArtifact } from "./projectMemoryHelpers";
import { runWithErrorToast, type ControllerContext } from "./types";

export async function loadProjectArtifacts(
  ctx: ControllerContext,
  projectId: string
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load project artifacts", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACTS_LIST,
      reqSchema: ListProjectArtifactsRequestSchema,
      reqInit: { projectId },
      resSchema: ListProjectArtifactsResponseSchema,
    });
    ctx.store.setState((s) => ({
      projectArtifactsByProjectId: {
        ...s.projectArtifactsByProjectId,
        [projectId]: res.artifacts.map(mapArtifact),
      },
    }));
  });
}

export async function readProjectArtifact(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.readArtifact">
): Promise<void> {
  if (ctx.store.getState().activeProjectId !== intent.projectId) return;
  const artifactRequest = { projectId: intent.projectId, path: intent.path };
  const selected = () => {
    const state = ctx.store.getState();
    return state.activeProjectId === intent.projectId && state.artifactRequest === artifactRequest;
  };
  ctx.store.setState({
    artifactRequest,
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
    if (!selected()) return;
    ctx.store.setState({
      selectedArtifactPath: res.artifact?.path ?? intent.path,
      selectedArtifactContent: res.content,
      selectedArtifactMediaType: res.artifact?.mediaType ?? null,
      selectedArtifactTruncated: res.truncated,
      selectedArtifactLoading: false,
      selectedArtifactError: null,
    });
  } catch (err) {
    if (!selected()) return;
    ctx.store.setState({
      selectedArtifactContent: null,
      selectedArtifactLoading: false,
      selectedArtifactError: formatKnowledgeError(err, "Failed to read artifact"),
    });
  }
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
      ...(s.artifactRequest?.projectId === intent.projectId &&
        s.selectedArtifactPath === intent.path && { artifactRequest: undefined }),
    }));
  });
}

export function clearSelectedArtifact(ctx: ControllerContext): void {
  ctx.store.setState({ artifactRequest: undefined });
}
