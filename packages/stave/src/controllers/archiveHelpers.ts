import { persistSessionBookmarks } from "../state/sessionBookmarks";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { refreshProjectWorkspace } from "./projectHelpers";
import {
  ClefOp,
  DeleteProjectRequestSchema,
  ProjectSchema,
  PurgeArchivedSessionsRequestSchema,
  WorkspaceRemovalSchema,
  SessionSchema,
  SetProjectArchivedRequestSchema,
  SetSessionArchivedRequestSchema,
} from "@solir/protocol";
import { mapProject, mapSession } from "../clef/mappers";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { applyWorkspaceRemoval, projectUpdated, sessionUpdated } from "./sessionPurgeState";
import { runWithErrorToast, type ControllerContext } from "./types";

export async function setSessionArchived(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.setArchived">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to update session archive state", async () => {
    const updated = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_SET_ARCHIVED,
        reqSchema: SetSessionArchivedRequestSchema,
        reqInit: { sessionId: intent.sessionId, archived: intent.archived },
        resSchema: SessionSchema,
      })
    );
    ctx.store.setState((s) => sessionUpdated(s, updated));
  });
}

export async function setProjectArchived(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.setArchived">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to update project archive state", async () => {
    const updated = mapProject(
      await ctx.clef.call({
        op: ClefOp.PROJECT_SET_ARCHIVED,
        reqSchema: SetProjectArchivedRequestSchema,
        reqInit: { projectId: intent.projectId, archived: intent.archived },
        resSchema: ProjectSchema,
      })
    );
    ctx.store.setState((s) => projectUpdated(s, updated));
  });
}

export async function deleteProject(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.delete">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to remove project", async () => {
    const result = await ctx.clef.call({
      op: ClefOp.PROJECT_DELETE,
      reqSchema: DeleteProjectRequestSchema,
      reqInit: { projectId: intent.projectId },
      resSchema: WorkspaceRemovalSchema,
    });
    ctx.store.setState((s) => applyWorkspaceRemoval(s, result));
  });
}

function formatPurgeToast(count: number): string {
  if (count === 1) return "Cleared 1 archived session";
  return `Cleared ${count} archived sessions`;
}

export async function purgeArchivedSessions(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.purgeArchived">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to purge archived sessions", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_PURGE_ARCHIVED,
      reqSchema: PurgeArchivedSessionsRequestSchema,
      reqInit: { sessionIds: [...(intent.sessionIds ?? [])] },
      resSchema: WorkspaceRemovalSchema,
    });
    const count = res.deletedSessionIds.length;
    if (!count) return;
    ctx.store.setState((s) => applyWorkspaceRemoval(s, res));
    ctx.showToast(formatPurgeToast(count));
  });
}

export function attachSessionRestoration(ctx: ControllerContext) {
  return ctx.store.subscribe((state, prev) => {
    if (state.bookmarkedBlockIdsBySession !== prev.bookmarkedBlockIdsBySession)
      persistSessionBookmarks(ctx.native.storage, state.bookmarkedBlockIdsBySession);
    if (state.activeSessionId === prev.activeSessionId || state.sessions === prev.sessions) return;
    const target = state.sessions.find((s) => s.id === state.activeSessionId);
    if (target && (target.eventCount || target.lastSeq || target.executionEnv === "remote"))
      void loadSessionBlocks(ctx, target.id);
    if (prev.connected && state.activeProjectId)
      void refreshProjectWorkspace(ctx, state.activeProjectId, state.activeSessionId);
  });
}
