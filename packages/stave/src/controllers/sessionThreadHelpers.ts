import {
  ClefOp,
  DeleteSessionRequestSchema,
  ForkSessionRequestSchema,
  MergeSessionRequestSchema,
  MergeSessionResponseSchema,
  SessionSchema,
  StopSessionRequestSchema,
  TurnEventSchema,
  type SessionSummary,
  type WorkspaceProject,
  type WorktreeRecoveryNotice,
} from "@solir/protocol";
import { mapSession } from "../clef/mappers";
import type { ParsedIntentByKind } from "../intents";
import {
  buildWorktreeRecoveryNotice,
  clearUnreadEntry,
  evictPassiveSessionBlocks,
  type StaveState,
} from "../state/store";
import { resolveCliSelection } from "./cliSelection";
import { resolveSelectEnvPatch } from "./connectorSendHelper";
import { findProjectMainSessionId, refreshProjectWorkspace } from "./projectHelpers";
import { loadSessionBlocksIfNeeded } from "./sessionBlockLoader";
import { updateSessionStreaming } from "./syncController";
import { runWithErrorToast, type ControllerContext } from "./types";

export function keepOrClearProjectItems<T>(
  projectId: string | null,
  items: readonly T[]
): readonly T[] {
  if (projectId) return items;
  return [];
}

function resolveArchivedSessions(
  sessions: readonly SessionSummary[],
  sessionId: string
): readonly SessionSummary[] {
  return sessions.map((s) => {
    if (s.id === sessionId) return { ...s, archived: true };
    return s;
  });
}

function resolveFallbackSessionAfterDelete(
  remaining: readonly SessionSummary[],
  projects: readonly WorkspaceProject[],
  deletedProjectId: string | undefined
): SessionSummary | undefined {
  if (deletedProjectId) {
    const mainId = findProjectMainSessionId(projects, remaining, deletedProjectId);
    if (mainId) return remaining.find((s) => s.id === mainId);
  }
  return remaining.find((s) => !s.archived);
}

function formatMergeConflictToast(detail: string, conflictFiles: readonly string[]): string {
  if (conflictFiles.length === 0) {
    return detail || "Merge conflict detected";
  }
  return `Merge conflict: ${conflictFiles.slice(0, 3).join(", ")}`;
}

export async function selectSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.select">
): Promise<void> {
  let nextProjectId: string | null = null;
  ctx.store.setState((prev) => {
    const targetSession = prev.sessions.find((s) => s.id === intent.sessionId);
    const cliPatch = resolveCliSelection(
      prev.clis,
      targetSession?.cli,
      targetSession?.model,
      targetSession?.effort
    );
    nextProjectId = targetSession?.projectId ?? null;
    let nextQuote = prev.composerQuote;
    if (prev.activeSessionId !== intent.sessionId) {
      nextQuote = null;
    }
    const intermediate: StaveState = {
      ...prev,
      activeSessionId: intent.sessionId,
      activeProjectId: nextProjectId,
      ...resolveSelectEnvPatch(prev, targetSession),
      composerQuote: nextQuote,
      isStreaming: Boolean(prev.streamingBySession[intent.sessionId]),
      ...cliPatch,
      activeTab: "chat",
      activeDestination: "home",
      mobileDrawerOpen: false,
      unreadBySession: clearUnreadEntry(prev.unreadBySession, intent.sessionId),
      diffs: keepOrClearProjectItems(nextProjectId, prev.diffs),
      files: keepOrClearProjectItems(nextProjectId, prev.files),
    };
    return { ...intermediate, ...evictPassiveSessionBlocks(intermediate, intent.sessionId) };
  });
  await loadSessionBlocksIfNeeded(ctx, intent.sessionId);
  if (nextProjectId) {
    await refreshProjectWorkspace(ctx, nextProjectId, intent.sessionId);
  }
}

export async function deleteSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.delete">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to remove session", async () => {
    const deleted = ctx.store.getState().sessions.find((s) => s.id === intent.sessionId);
    await ctx.clef.call({
      op: ClefOp.SESSION_DELETE,
      reqSchema: DeleteSessionRequestSchema,
      reqInit: { sessionId: intent.sessionId },
      resSchema: SessionSchema,
    });
    const prev = ctx.store.getState();
    const remaining = prev.sessions.filter((s) => s.id !== intent.sessionId);
    let nextActive = prev.activeSessionId;
    let nextProjectId = prev.activeProjectId;
    if (prev.activeSessionId === intent.sessionId) {
      const fallback = resolveFallbackSessionAfterDelete(
        remaining,
        prev.projects,
        deleted?.projectId
      );
      nextActive = fallback?.id ?? "";
      nextProjectId = fallback?.projectId ?? null;
    }
    const recoveryNotice = buildWorktreeRecoveryNotice(deleted);
    ctx.store.setState({
      sessions: remaining,
      activeSessionId: nextActive,
      activeProjectId: nextProjectId,
      isStreaming: Boolean(prev.streamingBySession[nextActive]),
      worktreeRecoveryNotice: recoveryNotice ?? prev.worktreeRecoveryNotice,
    });
    ctx.showToast("Session removed");
    if (nextProjectId) {
      await refreshProjectWorkspace(ctx, nextProjectId, nextActive);
    }
  });
}

export async function stopSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.stop">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to stop session", async () => {
    await ctx.clef.call({
      op: ClefOp.SESSION_STOP,
      reqSchema: StopSessionRequestSchema,
      reqInit: { sessionId: intent.sessionId },
      resSchema: TurnEventSchema,
    });
    ctx.store.setState(updateSessionStreaming(ctx.store.getState(), intent.sessionId, false));
  });
}

export async function forkSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.fork">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to fork session", async () => {
    const forked = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_FORK,
        reqSchema: ForkSessionRequestSchema,
        reqInit: { sessionId: intent.sessionId, newWorktree: intent.newWorktree },
        resSchema: SessionSchema,
      })
    );
    const prev = ctx.store.getState();
    ctx.store.setState({
      sessions: [forked, ...prev.sessions],
      activeSessionId: forked.id,
      activeProjectId: forked.projectId ?? null,
      isStreaming: Boolean(prev.streamingBySession[forked.id]),
    });
    if (forked.projectId) {
      await refreshProjectWorkspace(ctx, forked.projectId, forked.id);
    }
  });
}

function applyMergedCleanupState(
  ctx: ControllerContext,
  sessionId: string,
  projectId: string,
  recoveryNotice: WorktreeRecoveryNotice | null
): string {
  const latest = ctx.store.getState();
  const remaining = latest.sessions.filter((s) => s.id !== sessionId);
  const nextActive =
    findProjectMainSessionId(latest.projects, remaining, projectId) || latest.activeSessionId;
  ctx.store.setState({
    sessions: resolveArchivedSessions(latest.sessions, sessionId),
    activeSessionId: nextActive,
    worktreeRecoveryNotice: recoveryNotice ?? latest.worktreeRecoveryNotice,
  });
  return nextActive;
}

function applyPostMergeCleanup(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.merge">,
  target: SessionSummary | undefined,
  projectId: string
): string {
  const latest = ctx.store.getState();
  if (!intent.cleanupWorktree) return latest.activeSessionId;
  const recoveryNotice = buildWorktreeRecoveryNotice(target);
  if (projectId) {
    return applyMergedCleanupState(ctx, intent.sessionId, projectId, recoveryNotice);
  }
  if (recoveryNotice) {
    ctx.store.setState({ worktreeRecoveryNotice: recoveryNotice });
  }
  return latest.activeSessionId;
}

export async function mergeSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.merge">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to merge worktree thread", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_MERGE,
      reqSchema: MergeSessionRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        commitMessage: intent.commitMessage ?? "",
        cleanupWorktree: intent.cleanupWorktree,
      },
      resSchema: MergeSessionResponseSchema,
    });
    if (!res.merged) {
      ctx.showToast(formatMergeConflictToast(res.detail, res.conflictFiles));
      return;
    }
    ctx.showToast(res.detail || `Merged into ${res.targetBranch}`);
    const latest = ctx.store.getState();
    const target = latest.sessions.find((s) => s.id === intent.sessionId);
    const projectId = target?.projectId ?? latest.activeProjectId ?? "";
    const nextActive = applyPostMergeCleanup(ctx, intent, target, projectId);
    if (projectId) {
      await refreshProjectWorkspace(ctx, projectId, nextActive);
    }
  });
}

export async function refreshActiveWorkspaceDiff(ctx: ControllerContext): Promise<void> {
  const state = ctx.store.getState();
  if (!state.activeProjectId) return;
  await refreshProjectWorkspace(ctx, state.activeProjectId, state.activeSessionId);
}
