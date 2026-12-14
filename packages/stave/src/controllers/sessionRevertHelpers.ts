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
import type { ParsedIntentByKind } from "../intents";
import { evictSessionBlocksPatch, type StaveState } from "../state/store";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { runWithErrorToast, type ControllerContext } from "./types";

function buildRestoredPromptPatch(state: StaveState, restoredPrompt: string): Partial<StaveState> {
  if (!restoredPrompt.trim()) return {};
  return {
    composerDraftSeed: restoredPrompt,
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
  const res = await ctx.clef.call({
    op: ClefOp.PROJECT_DIFF,
    reqSchema: ProjectDiffRequestSchema,
    reqInit: { projectId, sessionId },
    resSchema: ProjectDiffResponseSchema,
  });
  ctx.store.setState({ diffs: res.files.map(mapDiffFile) });
}

export async function revertSession(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"session.revert">
): Promise<void> {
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
      ctx.store.setState((s) => ({
        ...evictSessionBlocksPatch(s, targetSessionId, result.revertedSeq),
        ...buildRestoredPromptPatch(s, result.restoredPrompt),
      }));
      await loadSessionBlocks(ctx, targetSessionId, true);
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
  await loadSessionBlocks(ctx, intent.sessionId, intent.force);
}
