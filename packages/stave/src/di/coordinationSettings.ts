import type { ControllerContext } from "../controllers/types";
import type { StaveState } from "../state/types";
import { modelAvailable } from "../types/runtimeModels";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { sendCoordination, refreshCoordinationSettings } from "../clef/coordinationSettings";

export function coordinationHandlers(
  ctx: ControllerContext
): Pick<
  ParsedIntentRegistry,
  | "project.coordinationRefresh"
  | "project.coordinationMode"
  | "project.coordinationSave"
  | "project.coordinationResolve"
> {
  return {
    "project.coordinationRefresh": ({ projectId }) => refreshCoordinationSettings(ctx, projectId),
    "project.coordinationMode": (change) => sendCoordination(ctx, change.projectId, change),
    "project.coordinationSave": (change) => sendCoordination(ctx, change.projectId, change),
    "project.coordinationResolve": (change) => sendCoordination(ctx, change.projectId, change),
  };
}

export function changeThreadPreference(
  ctx: ControllerContext,
  state: StaveState,
  intent: ParsedIntentByKind<"project.threadOptions">
) {
  const selection = { model: intent.model, effort: intent.effort };
  const { expectedRevision, toolId } = intent;
  if (!expectedRevision || !toolId || state.selectedCli !== toolId || !state.activeProjectId)
    return;
  if (selection.model && !modelAvailable(state, state.activeSessionId, toolId, selection)) {
    ctx.showToast(ctx.i18n.t("web:composer.modelUnavailable"));
    return;
  }
  let newThreads;
  if (selection.model) newThreads = { ...selection, toolId };
  return sendCoordination(ctx, state.activeProjectId, {
    kind: "newThreads",
    expectedRevision,
    projectId: state.activeProjectId,
    newThreads,
  });
}
