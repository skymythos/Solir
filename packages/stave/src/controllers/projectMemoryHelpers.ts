import {
  ClefOp,
  ProjectMemoryRequestSchema,
  ProjectMemoryResponseSchema,
  SetProjectMemoryRequestSchema,
  type ProjectMemoryResponse,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { memoryBusy, memoryPatch } from "../state/projectMemory";
import { formatKnowledgeError, type ControllerContext } from "./types";

const errors = {
  loading: "Failed to load project memory",
  saving: "Failed to save project memory",
};

async function updateMemory(
  ctx: ControllerContext,
  projectId: string,
  activity: keyof typeof errors,
  request: () => Promise<ProjectMemoryResponse>
): Promise<void> {
  const entry = () => ctx.store.getState().projectMemoryByProjectId[projectId];
  const saving = activity === "saving";
  if (memoryBusy(entry(), saving)) return;
  ctx.store.setState(memoryPatch(projectId, { activity }));
  const pending = entry();
  try {
    const snapshot = await request();
    if (entry() !== pending) return;
    if (snapshot.projectId && snapshot.projectId !== projectId)
      throw new Error("Project memory response belongs to another project");
    ctx.store.setState(memoryPatch(projectId, { snapshot }));
    if (saving) ctx.showToast(ctx.i18n.t("web:projectKnowledge.saved"));
  } catch (err) {
    if (entry() !== pending) return;
    const error = formatKnowledgeError(err, errors[activity]);
    ctx.store.setState(memoryPatch(projectId, { activity, error }));
    if (saving) ctx.showToast(error);
  }
}

export function loadProjectMemory(ctx: ControllerContext, projectId: string): Promise<void> {
  return updateMemory(ctx, projectId, "loading", () =>
    ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_GET,
      reqSchema: ProjectMemoryRequestSchema,
      reqInit: { projectId },
      resSchema: ProjectMemoryResponseSchema,
    })
  );
}

export function saveProjectMemory(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.saveMemory">
): Promise<void> {
  const { projectId, content, expectedRevision = "absent" } = intent;
  return updateMemory(ctx, projectId, "saving", () =>
    ctx.clef.call({
      op: ClefOp.PROJECT_MEMORY_SET,
      reqSchema: SetProjectMemoryRequestSchema,
      reqInit: { projectId, content, expectedRevision },
      resSchema: ProjectMemoryResponseSchema,
    })
  );
}
