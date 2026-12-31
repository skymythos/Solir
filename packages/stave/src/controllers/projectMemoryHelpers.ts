import {
  ClefOp,
  ProjectMemoryRequestSchema,
  ProjectMemoryResponseSchema,
  SetProjectMemoryRequestSchema,
  type PbProjectArtifact,
  type ProjectArtifactSummary,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { memoryPatch } from "../state/projectMemory";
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

export async function loadProjectMemory(ctx: ControllerContext, projectId: string): Promise<void> {
  const current = ctx.store.getState().projectMemoryByProjectId[projectId];
  if (current?.loading || current?.saving) return;
  ctx.store.setState(memoryPatch(projectId, { activity: "loading" }));

  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_GET,
      reqSchema: ProjectMemoryRequestSchema,
      reqInit: { projectId },
      resSchema: ProjectMemoryResponseSchema,
    });
    ctx.store.setState(memoryPatch(projectId, { snapshot: res }));
  } catch (err) {
    const msg = formatKnowledgeError(err, "Failed to load project memory");
    ctx.store.setState(memoryPatch(projectId, { activity: "loading", error: msg }));
  }
}

export async function saveProjectMemory(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.saveMemory">
): Promise<void> {
  const projectId = intent.projectId;
  const current = ctx.store.getState().projectMemoryByProjectId[projectId];
  if (current?.loading || current?.saving) return;
  ctx.store.setState(memoryPatch(projectId, { activity: "saving" }));

  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_SET,
      reqSchema: SetProjectMemoryRequestSchema,
      reqInit: {
        projectId,
        content: intent.content,
        expectedRevision: intent.expectedRevision ?? "absent",
      },
      resSchema: ProjectMemoryResponseSchema,
    });
    ctx.store.setState(memoryPatch(projectId, { snapshot: res }));
    ctx.showToast(ctx.i18n.t("web:thread.savedMemory"));
  } catch (err) {
    const msg = formatKnowledgeError(err, "Failed to save project memory");
    ctx.store.setState(memoryPatch(projectId, { activity: "saving", error: msg }));
    ctx.showToast(msg);
  }
}
