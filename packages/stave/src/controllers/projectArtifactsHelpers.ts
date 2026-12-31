import {
  artifactList,
  openingArtifact,
  loadedArtifact,
  mapArtifact,
} from "../types/projectKnowledge";
import {
  ClefOp,
  DeleteProjectArtifactRequestSchema,
  ListProjectArtifactsRequestSchema,
  ListProjectArtifactsResponseSchema,
  ReadProjectArtifactRequestSchema,
  ReadProjectArtifactResponseSchema,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { formatKnowledgeError, runWithErrorToast, type ControllerContext } from "./types";

export async function loadProjectArtifacts(
  ctx: ControllerContext,
  projectId: string
): Promise<void> {
  if (ctx.store.getState().activeProjectId !== projectId) return;
  const artifactListRequest = { projectId };
  ctx.store.setState({ artifactListRequest });
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACTS_LIST,
      reqSchema: ListProjectArtifactsRequestSchema,
      reqInit: { projectId },
      resSchema: ListProjectArtifactsResponseSchema,
    });
    const state = ctx.store.getState();
    if (state.artifactListRequest !== artifactListRequest) return;
    if (res.projectId && res.projectId !== projectId)
      throw new Error("Project changed while loading artifacts");
    ctx.store.setState(artifactList(state, projectId, res.artifacts.map(mapArtifact)));
  } catch (error) {
    if (ctx.store.getState().artifactListRequest !== artifactListRequest) return;
    ctx.store.setState({ artifactListRequest: undefined });
    ctx.showToast(formatKnowledgeError(error, "Failed to load project artifacts"));
  }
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
  ctx.store.setState(openingArtifact(artifactRequest));
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACT_READ,
      reqSchema: ReadProjectArtifactRequestSchema,
      reqInit: { projectId: intent.projectId, path: intent.path },
      resSchema: ReadProjectArtifactResponseSchema,
    });
    if (!selected()) return;
    ctx.store.setState(loadedArtifact(ctx.store.getState(), artifactRequest, res));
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
  if (ctx.store.getState().activeProjectId !== intent.projectId) return;
  await runWithErrorToast(ctx, "Failed to delete artifact", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_ARTIFACT_DELETE,
      reqSchema: DeleteProjectArtifactRequestSchema,
      reqInit: { projectId: intent.projectId, path: intent.path },
      resSchema: ListProjectArtifactsResponseSchema,
    });
    const state = ctx.store.getState();
    if (state.activeProjectId !== intent.projectId) return;
    if (res.projectId && res.projectId !== intent.projectId)
      throw new Error("Project changed while deleting artifact");
    ctx.store.setState(artifactList(state, intent.projectId, res.artifacts.map(mapArtifact)));
  });
}

export function clearSelectedArtifact(ctx: ControllerContext): void {
  ctx.store.setState({ artifactRequest: undefined });
}
