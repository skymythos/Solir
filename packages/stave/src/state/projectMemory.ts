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
