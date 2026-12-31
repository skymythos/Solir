import type { ControllerContext } from "../controllers/types";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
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
