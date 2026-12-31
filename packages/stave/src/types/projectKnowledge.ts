import { localProjectMain, type ProjectLocation, type ProjectThreadView } from "./threadPanel";
import type {
  PbProjectArtifact,
  ProjectArtifactSummary,
  ReadProjectArtifactResponse,
} from "@solir/protocol";

export function mapArtifact(raw: PbProjectArtifact): ProjectArtifactSummary {
  return {
    path: raw.path,
    title: raw.title || raw.path,
    mediaType: raw.mediaType,
    size: Number(raw.size),
    revision: raw.revision,
    producerThreadId: raw.producerThreadId,
    producerTitle: raw.producerTitle,
    updatedAt: raw.updatedAt,
    text: raw.text,
  };
}

interface ArtifactRequest {
  readonly projectId: string;
  readonly path: string;
}
interface ArtifactState {
  readonly artifactRequest?: ArtifactRequest;
  readonly projectArtifactsByProjectId: Readonly<Record<string, readonly ProjectArtifactSummary[]>>;
}

export function artifactList(
  state: ArtifactState,
  projectId: string,
  artifacts: readonly ProjectArtifactSummary[]
) {
  const path = state.artifactRequest?.path;
  const before = state.projectArtifactsByProjectId[projectId]?.find((row) => row.path === path);
  const after = artifacts.find((row) => row.path === path);
  const changed =
    !after ||
    before?.revision !== after.revision ||
    before.producerThreadId !== after.producerThreadId;
  return {
    artifactListRequest: undefined,
    projectArtifactsByProjectId: { ...state.projectArtifactsByProjectId, [projectId]: artifacts },
    ...(changed && { artifactRequest: undefined }),
  };
}

export function openingArtifact(artifactRequest: ArtifactRequest) {
  return {
    artifactRequest,
    selectedArtifactPath: artifactRequest.path,
    selectedArtifactContent: null,
    selectedArtifactMediaType: null,
    selectedArtifactTruncated: false,
    selectedArtifactLoading: true,
    selectedArtifactError: null,
  };
}

export function loadedArtifact(
  state: ArtifactState,
  request: ArtifactRequest,
  res: ReadProjectArtifactResponse
) {
  const { projectId, path } = request;
  if (res.projectId !== projectId || res.artifact?.path !== path)
    throw new Error("Artifact changed");
  const selected = state.projectArtifactsByProjectId[projectId]?.find((row) => row.path === path);
  if (
    selected &&
    (selected.revision !== res.artifact.revision ||
      selected.producerThreadId !== res.artifact.producerThreadId)
  )
    throw new Error("Artifact changed. Reload before previewing.");
  return {
    selectedArtifactPath: path,
    selectedArtifactContent: res.content,
    selectedArtifactMediaType: res.artifact.mediaType,
    selectedArtifactTruncated: res.truncated,
    selectedArtifactLoading: false,
    selectedArtifactError: null,
  };
}

interface ContextView extends ProjectLocation {
  readonly projectThreads: ProjectThreadView;
  readonly summaryOpen?: boolean;
  readonly activeTab: string;
  readonly files: readonly { readonly path: string; readonly kind: string }[];
}

export function listedContextSource(state: ContextView, path: string) {
  if (!state.summaryOpen || state.activeTab !== "chat" || state.projectThreads.pane !== "files")
    return false;
  if (!localProjectMain(state)) return false;
  return state.files.some((file) => file.kind === "file" && file.path === path);
}
