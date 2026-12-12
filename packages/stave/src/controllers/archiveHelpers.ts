import {
  ClefOp,
  DeleteProjectRequestSchema,
  ProjectSchema,
  PurgeArchivedSessionsRequestSchema,
  PurgeArchivedSessionsResponseSchema,
  SessionSchema,
  SetProjectArchivedRequestSchema,
  SetSessionArchivedRequestSchema,
} from "@solir/protocol";
import { mapProject, mapSession } from "../clef/mappers";
import type { ParsedIntentByKind } from "../intents";
import { persistSessionBookmarks } from "../state/store";
import { refreshProjectWorkspace } from "./projectHelpers";
import { prunePurgedSessionState } from "./sessionPurgeState";
import { runWithErrorToast, type ControllerContext } from "./types";

function pickNextUnarchivedSessionId(
  sessions: readonly { readonly id: string; readonly archived?: boolean }[]
): string {
  const next = sessions.find((s) => !s.archived);
  if (next) return next.id;
  return "";
}

function replaceOrPrepend<T extends { readonly id: string }>(
  items: readonly T[],
  updated: T
): readonly T[] {
  let found = false;
  const mapped = items.map((item) => {
    if (item.id === updated.id) {
      found = true;
      return updated;
    }
    return item;
  });
  if (found) return mapped;
  return [updated, ...mapped];
}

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
    const prev = ctx.store.getState();
    const sessions = replaceOrPrepend(prev.sessions, updated);
    let nextActive = prev.activeSessionId;
    if (intent.archived && prev.activeSessionId === intent.sessionId) {
      nextActive = pickNextUnarchivedSessionId(sessions);
    }
    ctx.store.setState({ sessions, activeSessionId: nextActive });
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
    const prev = ctx.store.getState();
    const projects = replaceOrPrepend(prev.projects, updated);
    let nextProjectId = prev.activeProjectId;
    if (intent.archived && prev.activeProjectId === intent.projectId) {
      nextProjectId = null;
    }
    ctx.store.setState({ projects, activeProjectId: nextProjectId });
  });
}

function keepProjectItems<T>(projectId: string | null, items: readonly T[]): readonly T[] {
  if (projectId) return items;
  return [];
}

export async function deleteProject(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.delete">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to remove project", async () => {
    await ctx.clef.call({
      op: ClefOp.PROJECT_DELETE,
      reqSchema: DeleteProjectRequestSchema,
      reqInit: { projectId: intent.projectId },
      resSchema: ProjectSchema,
    });
    const prev = ctx.store.getState();
    const remaining = prev.projects.filter((p) => p.id !== intent.projectId);
    const remainingSessions = prev.sessions.filter((s) => s.projectId !== intent.projectId);
    let nextProjectId = prev.activeProjectId;
    let nextSessionId = prev.activeSessionId;
    if (prev.activeProjectId === intent.projectId) {
      nextProjectId = null;
    }
    if (!remainingSessions.some((s) => s.id === nextSessionId)) {
      nextSessionId = pickNextUnarchivedSessionId(remainingSessions);
      const nextSess = remainingSessions.find((s) => s.id === nextSessionId);
      nextProjectId = nextSess?.projectId ?? nextProjectId;
    }
    ctx.store.setState({
      projects: remaining,
      sessions: remainingSessions,
      activeProjectId: nextProjectId,
      activeSessionId: nextSessionId,
      diffs: keepProjectItems(nextProjectId, prev.diffs),
      files: keepProjectItems(nextProjectId, prev.files),
    });
  });
}

function normalizePurgeSessionIds(ids: readonly string[] | undefined): string[] {
  if (!ids) return [];
  return [...ids];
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
      reqInit: { sessionIds: normalizePurgeSessionIds(intent.sessionIds) },
      resSchema: PurgeArchivedSessionsResponseSchema,
    });
    const deletedSet = new Set(res.deletedSessionIds);
    if (deletedSet.size === 0) return;

    const prev = ctx.store.getState();
    const remaining = prev.sessions.filter((s) => !deletedSet.has(s.id));
    const activeChanged = deletedSet.has(prev.activeSessionId);
    let nextActive = prev.activeSessionId;
    let nextProjectId = prev.activeProjectId;
    if (activeChanged) {
      nextActive = pickNextUnarchivedSessionId(remaining);
      const nextSess = remaining.find((s) => s.id === nextActive);
      nextProjectId = nextSess?.projectId ?? null;
    }

    ctx.store.setState(
      prunePurgedSessionState(prev, deletedSet, {
        activeSessionId: nextActive,
        activeProjectId: nextProjectId,
        activeChanged,
      })
    );
    const nextBookmarks = ctx.store.getState().bookmarkedBlockIdsBySession;
    if (nextBookmarks !== prev.bookmarkedBlockIdsBySession) {
      persistSessionBookmarks(ctx.native.storage, nextBookmarks);
    }
    ctx.showToast(formatPurgeToast(deletedSet.size));
    if (activeChanged && nextProjectId) {
      await refreshProjectWorkspace(ctx, nextProjectId, nextActive);
    }
  });
}
