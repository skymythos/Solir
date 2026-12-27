import {
  ClefOp,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  RevertSessionRequestSchema,
  RevertSessionResponseSchema,
  type SessionRevertResult,
} from "@solir/protocol";
import { mapDiffFile } from "../clef/catalogMappers";
import { mapRevertSessionResponse } from "../clef/mappers";
import { updateSessionView } from "../state/sessionView";
import type { SessionView } from "../state/viewTypes";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { evictSessionBlocksPatch } from "../state/sessionHydration";
import type { StaveState } from "../state/types";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { runWithErrorToast, type ControllerContext } from "./types";

function buildRestoredPromptPatch(
  state: SessionView,
  restoredPrompt: string
): Partial<SessionView> {
  if (!restoredPrompt.trim()) return {};
  return {
    composerReferences: [],
    composerDraft: restoredPrompt,
    composerDraftNonce: state.composerDraftNonce + 1,
  };
}

function formatRevertToast(result: SessionRevertResult): string {
  if (result.gitReverted && result.chatReverted) {
    return "Reverted chat and code to checkpoint";
  }
  if (result.gitReverted) {
    return "Reverted code to checkpoint";
  }
  return "Reverted chat to checkpoint";
}

function resolveRevertProjectId(state: StaveState, sessionId: string): string | null {
  const target = state.sessions.find((s) => s.id === sessionId);
  if (target?.projectId) return target.projectId;
  return state.activeProjectId;
}

async function refreshDiffAfterRevert(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  const key = ctx.store.getState().sessionViewKey;
  const res = await ctx.clef.call({
    op: ClefOp.PROJECT_DIFF,
    reqSchema: ProjectDiffRequestSchema,
    reqInit: { projectId, sessionId },
    resSchema: ProjectDiffResponseSchema,
  });
  if (
    ctx.store.getState().sessionViewKey !== key ||
    ctx.store.getState().activeSessionId !== sessionId
  )
    return;
  ctx.store.setState({ diffs: res.files.map(mapDiffFile) });
}

async function restoreConversation(
  ctx: ControllerContext,
  initial: StaveState,
  sid: string,
  result: SessionRevertResult
) {
  const before = initial.sessions.find((row) => row.id === sid);
  const current = ctx.store.getState().sessions.find((row) => row.id === sid);
  if (!current || !before) return;
  if (sid === initial.activeSessionId) {
    updateSessionView(ctx.store, initial.sessionViewKey, (view) => {
      if (view.composerDraftNonce !== initial.composerDraftNonce) return;
      return buildRestoredPromptPatch(view, result.restoredPrompt);
    });
  }
  if (current.epoch === before.epoch)
    ctx.store.setState((s) => evictSessionBlocksPatch(s, sid, result.revertedSeq));
  await loadSessionBlocks(ctx, sid);
}

export async function revertSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.revert">
): Promise<void> {
  const initial = ctx.store.getState();
  ctx.store.setState({ sessionReverting: true });
  try {
    await runWithErrorToast(ctx, "Failed to revert session", async () => {
      const result = mapRevertSessionResponse(
        await ctx.clef.call({
          op: ClefOp.SESSION_REVERT,
          reqSchema: RevertSessionRequestSchema,
          reqInit: {
            sessionId: intent.sessionId,
            checkpointId: intent.checkpointId ?? "",
            upToSeq: BigInt(intent.upToSeq ?? 0),
            revertGit: intent.revertGit,
            revertChat: intent.revertChat,
          },
          resSchema: RevertSessionResponseSchema,
        })
      );
      const targetSessionId = result.sessionId || intent.sessionId;
      if (result.chatReverted) await restoreConversation(ctx, initial, targetSessionId, result);
      if (result.gitReverted) {
        const projectId = resolveRevertProjectId(ctx.store.getState(), targetSessionId);
        if (projectId) {
          await refreshDiffAfterRevert(ctx, projectId, targetSessionId);
        }
      }
      ctx.showToast(formatRevertToast(result));
    });
  } finally {
    ctx.store.setState({ sessionReverting: false });
  }
}

export async function handleSessionLoadBlocks(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.loadBlocks">
): Promise<void> {
  await loadSessionBlocks(ctx, intent.sessionId, intent.force, intent.older);
}
