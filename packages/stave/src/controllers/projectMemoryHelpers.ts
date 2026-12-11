import {
  ClefOp,
  ListProjectArtifactsRequestSchema,
  ListProjectArtifactsResponseSchema,
  ProjectMemoryRequestSchema,
  ProjectMemoryResponseSchema,
  SetProjectMemoryRequestSchema,
  type PbProjectArtifact,
  type ProjectArtifactSummary,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents";
import type { ProjectMemoryEntry } from "../state/store";
import type { ControllerContext } from "./types";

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

export function formatKnowledgeError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

function emptyMemoryEntry(projectId: string): ProjectMemoryEntry {
  return { projectId, content: "", revision: "", updatedAt: "" };
}

export async function loadProjectMemory(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.loadMemory">
): Promise<void> {
  const projectId = intent.projectId;
  ctx.store.setState((s) => {
    const prevEntry = s.projectMemoryByProjectId[projectId] ?? emptyMemoryEntry(projectId);
    return {
      projectMemoryByProjectId: {
        ...s.projectMemoryByProjectId,
        [projectId]: { ...prevEntry, loading: true, error: null },
      },
    };
  });

  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_GET,
      reqSchema: ProjectMemoryRequestSchema,
      reqInit: { projectId },
      resSchema: ProjectMemoryResponseSchema,
    });
    ctx.store.setState((s) => ({
      projectMemoryByProjectId: {
        ...s.projectMemoryByProjectId,
        [projectId]: {
          projectId,
          content: res.content,
          revision: res.revision,
          updatedAt: res.updatedAt,
          loading: false,
          saving: false,
          error: null,
        },
      },
    }));
  } catch (err) {
    const msg = formatKnowledgeError(err, "Failed to load project memory");
    ctx.store.setState((s) => {
      const prevEntry = s.projectMemoryByProjectId[projectId] ?? emptyMemoryEntry(projectId);
      return {
        projectMemoryByProjectId: {
          ...s.projectMemoryByProjectId,
          [projectId]: { ...prevEntry, loading: false, error: msg },
        },
      };
    });
  }
}

export async function saveProjectMemory(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.saveMemory">
): Promise<void> {
  const projectId = intent.projectId;
  ctx.store.setState((s) => {
    const prevEntry = s.projectMemoryByProjectId[projectId] ?? emptyMemoryEntry(projectId);
    return {
      projectMemoryByProjectId: {
        ...s.projectMemoryByProjectId,
        [projectId]: { ...prevEntry, saving: true, error: null },
      },
    };
  });

  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_SET,
      reqSchema: SetProjectMemoryRequestSchema,
      reqInit: {
        projectId,
        content: intent.content,
        expectedRevision: intent.expectedRevision ?? "",
      },
      resSchema: ProjectMemoryResponseSchema,
    });
    ctx.store.setState((s) => ({
      projectMemoryByProjectId: {
        ...s.projectMemoryByProjectId,
        [projectId]: {
          projectId,
          content: res.content,
          revision: res.revision,
          updatedAt: res.updatedAt,
          loading: false,
          saving: false,
          error: null,
        },
      },
    }));
    ctx.showToast("Saved project memory");
  } catch (err) {
    const msg = formatKnowledgeError(err, "Failed to save project memory");
    ctx.store.setState((s) => {
      const prevEntry = s.projectMemoryByProjectId[projectId] ?? emptyMemoryEntry(projectId);
      return {
        projectMemoryByProjectId: {
          ...s.projectMemoryByProjectId,
          [projectId]: { ...prevEntry, saving: false, error: msg },
        },
      };
    });
    ctx.showToast(msg);
  }
}

export async function refreshProjectKnowledge(
  ctx: ControllerContext,
  projectId: string
): Promise<void> {
  if (!projectId) return;
  try {
    const [memRes, artRes] = await Promise.all([
      ctx.clef.call({
        op: ClefOp.PROJECT_MEMORY_GET,
        reqSchema: ProjectMemoryRequestSchema,
        reqInit: { projectId },
        resSchema: ProjectMemoryResponseSchema,
      }),
      ctx.clef.call({
        op: ClefOp.PROJECT_ARTIFACTS_LIST,
        reqSchema: ListProjectArtifactsRequestSchema,
        reqInit: { projectId },
        resSchema: ListProjectArtifactsResponseSchema,
      }),
    ]);
    ctx.store.setState((s) => ({
      projectMemoryByProjectId: {
        ...s.projectMemoryByProjectId,
        [projectId]: {
          projectId,
          content: memRes.content,
          revision: memRes.revision,
          updatedAt: memRes.updatedAt,
          loading: false,
          saving: false,
          error: null,
        },
      },
      projectArtifactsByProjectId: {
        ...s.projectArtifactsByProjectId,
        [projectId]: artRes.artifacts.map(mapArtifact),
      },
    }));
  } catch {
    return;
  }
}
