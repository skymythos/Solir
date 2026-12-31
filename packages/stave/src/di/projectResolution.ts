import {
  ClefOp,
  ResolveThreadRequestSchema,
  SessionSchema,
  type SessionSummary,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "../controllers/types";

export function saveResolution(
  ctx: ControllerContext,
  main: SessionSummary,
  intent: ParsedIntentByKind<"project.resolveThread">
) {
  return runWithErrorToast(ctx, "Could not save thread resolution", async () => {
    const result = await ctx.clef.call({
      op: ClefOp.PROJECT_RESOLVE_THREAD,
      reqSchema: ResolveThreadRequestSchema,
      reqInit: {
        sessionId: intent.id,
        projectId: main.projectId,
        parentSessionId: main.id,
        runId: intent.runId,
        expectedVersion: intent.expectedVersion,
        resolved: intent.resolved,
      },
      resSchema: SessionSchema,
    });
    const mark = result.threadResolution;
    if (
      result.id !== intent.id ||
      result.projectId !== main.projectId ||
      result.parentSessionId !== main.id ||
      !mark ||
      mark.runId !== intent.runId ||
      mark.version !== intent.expectedVersion + 1 ||
      mark.resolved !== intent.resolved
    )
      throw new Error("Thread resolution changed. Reload to see its current state.");
    ctx.store.setState((s) => ({
      sessions: s.sessions.map((item) => {
        if (
          item.id !== intent.id ||
          item.projectId !== main.projectId ||
          item.parentSessionId !== main.id
        )
          return item;
        if ((item.threadResolution?.version ?? 0) >= mark.version) return item;
        return { ...item, threadResolution: mark };
      }),
    }));
  });
}
