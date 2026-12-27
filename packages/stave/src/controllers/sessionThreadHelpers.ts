import {
  turnStatus,
  ClefOp,
  DeleteSessionRequestSchema,
  WorkspaceRemovalSchema,
  StopSessionRequestSchema,
  TurnEventSchema,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { buildWorktreeRecoveryNotice, clearUnreadEntry } from "../state/orchestrationState";
import { evictPassiveSessionBlocks } from "../state/sessionHydration";
import type { StaveState } from "../state/types";
import { applyWorkspaceRemoval } from "./sessionPurgeState";
import { refreshProjectWorkspace } from "./projectHelpers";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { openSideChat } from "./sideChatController";
import { recheckReceipt } from "./sendReceipt";
import { projectRun } from "./syncTurnReducers";
import { runWithErrorToast, type ControllerContext } from "./types";

export async function selectSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.select">
): Promise<void> {
  const state = ctx.store.getState();
  const child = state.sessions.find((row) => row.id === intent.sessionId && row.sideChat);
  if (!child) return selectMainChat(ctx, intent);
  const parent = state.sessions.find(
    (row) => row.id === child.parentSessionId && !row.archived && !row.sideChat
  );
  if (!parent || child.archived || parent.projectId !== child.projectId)
    return ctx.showToast(ctx.i18n.t("web:sidechat.expired"));
  const loading = selectMainChat(ctx, { kind: "session.select", sessionId: parent.id });
  await openSideChat(ctx, { kind: "sidechat.open", targetId: child.id });
  await loading;
}

async function selectMainChat(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.select">
) {
  let nextProjectId: string | null = null;
  ctx.store.setState((prev) => {
    const targetSession = prev.sessions.find((s) => s.id === intent.sessionId);
    let sidebarPinnedSessionId: string | null = null;
    if (intent.fromPinned && targetSession?.pinned) sidebarPinnedSessionId = intent.sessionId;
    nextProjectId = targetSession?.projectId ?? null;
    const intermediate: StaveState = {
      ...prev,
      activeSessionId: intent.sessionId,
      sidebarPinnedSessionId,
      projectOverview: null,
      activeProjectId: nextProjectId,
      isStreaming: Boolean(prev.streamingBySession[intent.sessionId]),
      activeTab: "chat",
      mobileDrawerOpen: false,
      unreadBySession: clearUnreadEntry(prev.unreadBySession, intent.sessionId),
    };
    return { ...intermediate, ...evictPassiveSessionBlocks(intermediate, intent.sessionId) };
  });
  await loadSessionBlocks(ctx, intent.sessionId);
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
    const result = await ctx.clef.call({
      op: ClefOp.SESSION_DELETE,
      reqSchema: DeleteSessionRequestSchema,
      reqInit: { sessionId: intent.sessionId },
      resSchema: WorkspaceRemovalSchema,
    });
    ctx.store.setState((s) => ({
      ...applyWorkspaceRemoval(s, result),
      worktreeRecoveryNotice: buildWorktreeRecoveryNotice(deleted) ?? s.worktreeRecoveryNotice,
    }));
    ctx.showToast("Session removed");
  });
}

export async function stopSession(ctx: ControllerContext, sessionId: string): Promise<void> {
  const state = ctx.store.getState();
  if (!sessionId || state.stopBySession[sessionId] === "stopping") return;
  const requestKey = state.pendingReceipts[sessionId];
  if (requestKey) {
    await runWithErrorToast(ctx, "Could not confirm send", () =>
      recheckReceipt(ctx, sessionId, requestKey)
    );
    return;
  }
  const target = state.sessions.find((s) => s.id === sessionId)?.latestRun;
  if (!target?.runId) return;
  ctx.store.setState((s) => ({
    stopBySession: { ...s.stopBySession, [sessionId]: "stopping" as const },
  }));
  await runWithErrorToast(ctx, "Failed to stop session", async () => {
    try {
      const response = await ctx.clef.call({
        op: ClefOp.SESSION_STOP,
        reqSchema: StopSessionRequestSchema,
        reqInit: {
          sessionId,
          expectedRunId: target.runId,
          reconcileInterrupted: target.status === turnStatus.unknown,
        },
        resSchema: TurnEventSchema,
      });
      ctx.store.setState((s) => {
        if (!s.stopBySession[sessionId]) return s;
        if (response.runId !== target.runId || !response.status) return s;
        return projectRun(s, response);
      });
    } catch (error) {
      if (!ctx.store.getState().stopBySession[sessionId]) return;
      ctx.store.setState((s) => ({
        stopBySession: { ...s.stopBySession, [sessionId]: "recheck" as const },
      }));
      throw error;
    }
  });
}

export async function refreshActiveWorkspaceDiff(ctx: ControllerContext): Promise<void> {
  const state = ctx.store.getState();
  if (!state.activeProjectId) return;
  await refreshProjectWorkspace(ctx, state.activeProjectId, state.activeSessionId);
}
