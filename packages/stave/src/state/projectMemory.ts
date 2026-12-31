import type { ProjectMemoryResponse } from "@solir/protocol";
import type { ProjectMemoryEntry, StaveState } from "./types";

type MemoryState = Pick<StaveState, "projectMemoryByProjectId">;
type MemoryResult =
  | { readonly activity: "loading" | "saving"; readonly error?: string }
  | { readonly snapshot: Pick<ProjectMemoryResponse, "content" | "revision" | "updatedAt"> };

function memoryEntry(
  projectId: string,
  previous: ProjectMemoryEntry | undefined,
  result: MemoryResult
): ProjectMemoryEntry {
  if ("snapshot" in result) {
    const { content, revision, updatedAt } = result.snapshot;
    return { projectId, content, revision, updatedAt, loading: false, saving: false, error: null };
  }
  const entry = previous ?? { projectId, content: "", revision: "", updatedAt: "" };
  return { ...entry, [result.activity]: result.error === undefined, error: result.error ?? null };
}

export function memoryPatch(projectId: string, result: MemoryResult) {
  return ({ projectMemoryByProjectId }: MemoryState): MemoryState => ({
    projectMemoryByProjectId: {
      ...projectMemoryByProjectId,
      [projectId]: memoryEntry(projectId, projectMemoryByProjectId[projectId], result),
    },
  });
}

export const EMPTY_ARTIFACT_SELECTION = {
  artifactRequest: undefined,
  selectedArtifactPath: null,
  selectedArtifactContent: null,
  selectedArtifactMediaType: null,
  selectedArtifactTruncated: false,
  selectedArtifactLoading: false,
  selectedArtifactError: null,
} as const;

export function retainProjectArtifact(next: StaveState): StaveState {
  if (next.artifactListRequest && next.artifactListRequest.projectId !== next.activeProjectId)
    next = { ...next, artifactListRequest: undefined };
  if (
    next.selectedArtifactPath === null ||
    next.artifactRequest?.projectId === next.activeProjectId
  )
    return next;
  return { ...next, ...EMPTY_ARTIFACT_SELECTION };
}

export function memoryBusy(current: ProjectMemoryEntry | undefined, saving: boolean) {
  return current?.saving || (saving && current?.loading);
}
