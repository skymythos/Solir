import {
  commitWidth,
  ClefOp,
  GitChangeHunkRequestSchema,
  GitStageUnstageRequestSchema,
  GitCommitRequestSchema,
  GitCommitResponseSchema,
  GitDiscardRequestSchema,
  GitStatusResponseSchema,
  type GitStatusResponse,
} from "@solir/protocol";
import { mapGitStatusResponse } from "../clef/workspaceOpsMappers";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { ClefRpcError } from "../clef/errors";
import { writableCopy } from "../state/reviewState";
import { activeToolOptions, reviewKey } from "../state/toolViews";
import { loadReview } from "./reviewController";
import type { StaveState } from "../state/types";
import { matchesWorkspace } from "../state/sessionView";
import { showErrorToast, type ControllerContext } from "./types";
import {
  refreshDiffQuiet,
  refreshGitStatusAndDiff,
  resolveWorkspaceSessionId,
} from "./workspaceOpsRefresh";

interface GitOpTarget {
  readonly kind: string;
  readonly projectId: string;
  readonly sessionId?: string;
}

export async function runGitOp(
  ctx: ControllerContext,
  target: GitOpTarget,
  fallbackError: string,
  task: (sessionId: string) => Promise<void>
) {
  const origin = ctx.store.getState();
  if (origin.gitBusy) return;
  const sessionId = resolveWorkspaceSessionId(origin, target.projectId, target.sessionId);
  const id = globalThis.crypto.randomUUID();
  const kind = target.kind;
  ctx.store.setState({ gitBusy: true, gitRequest: { id, kind, result: "pending" } });
  let result: "ok" | "failed" = "ok";
  try {
    await task(sessionId);
  } catch (error) {
    result = "failed";
    if (ctx.store.getState().gitRequest?.id === id) showErrorToast(ctx, error, fallbackError);
  } finally {
    if (ctx.store.getState().gitRequest?.id === id)
      ctx.store.setState({ gitBusy: false, gitRequest: { id, kind, result } });
  }
}

function currentRevision(state: StaveState, id: string) {
  const review = state.review;
  const options = activeToolOptions(state);
  if (
    review?.status === "ready" &&
    review.id === id &&
    review.key === reviewKey(options) &&
    !review.historical &&
    options.source !== "branch"
  )
    return review.revision;
}

async function refreshReviewedSource(ctx: ControllerContext, reviewId: string) {
  const after = ctx.store.getState();
  if (after.review?.id !== reviewId) return;
  if (after.workbenchTab !== "diff") return ctx.store.setState({ review: undefined });
  await loadReview(ctx);
}

function runReviewOp(
  ctx: ControllerContext,
  target: GitOpTarget & { readonly reviewId: string },
  task: (sessionId: string, expectedReview: string) => Promise<void>
) {
  const state = ctx.store.getState();
  if (state.gitBusy) return;
  const sessionId = resolveWorkspaceSessionId(state, target.projectId, target.sessionId);
  const revision = currentRevision(state, target.reviewId);
  if (
    !revision ||
    state.workbenchTab !== "diff" ||
    !writableCopy(state) ||
    !matchesWorkspace(state, target.projectId, sessionId)
  ) {
    ctx.showToast(ctx.i18n.t("web:review.changed"));
    return;
  }

  return runGitOp(ctx, target, ctx.i18n.t("web:review.actionFailed"), async () => {
    try {
      await task(sessionId, revision);
    } catch (error) {
      if (ctx.store.getState().sessionViewKey !== state.sessionViewKey) throw error;
      if (!(error instanceof ClefRpcError)) throw error;
      if (!["REVIEW_CHANGED", "WORKSPACE_PROTECTED"].includes(error.reason)) throw error;
      if (error.reason === "REVIEW_CHANGED")
        await refreshDiffQuiet(ctx, target.projectId, sessionId);
      await refreshReviewedSource(ctx, target.reviewId);
      throw new Error(ctx.i18n.t("web:review.changed"), { cause: error });
    }
    await refreshReviewedSource(ctx, target.reviewId);
  });
}

export function handleGitHunk(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.changeHunk">
) {
  const { projectId, path, patch, action } = intent;
  return runReviewOp(ctx, intent, async (sessionId, expectedReview) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_CHANGE_HUNK,
      reqSchema: GitChangeHunkRequestSchema,
      reqInit: { projectId, sessionId, path, patch, action, expectedReview },
      resSchema: GitStatusResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), projectId, sessionId)) return;
    applyPopulatedGitStatus(ctx, res);
    if (action === "discard") await refreshDiffQuiet(ctx, projectId, sessionId);
  });
}

function applyPopulatedGitStatus(ctx: ControllerContext, res: GitStatusResponse): void {
  if (!res.isGitRepo && !res.branch && res.files.length === 0) return;
  ctx.store.setState({ gitStatus: mapGitStatusResponse(res) });
}

export async function handleGitStageUnstage(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.stageUnstage">
): Promise<void> {
  await runReviewOp(ctx, intent, async (sessionId, expectedReview) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STAGE_UNSTAGE,
      reqSchema: GitStageUnstageRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        expectedReview,
        sessionId,
        paths: [...intent.paths],
        stage: intent.stage,
      },
      resSchema: GitStatusResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    applyPopulatedGitStatus(ctx, res);
  });
}

export async function handleGitDiscard(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.discard">
): Promise<void> {
  await runReviewOp(ctx, intent, async (sessionId, expectedReview) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_DISCARD,
      reqSchema: GitDiscardRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        expectedReview,
        sessionId,
        paths: [...intent.paths],
        includeUntracked: intent.includeUntracked,
      },
      resSchema: GitStatusResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    applyPopulatedGitStatus(ctx, res);
    await refreshDiffQuiet(ctx, intent.projectId, sessionId);
  });
}

export async function handleGitCommit(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.commit">
): Promise<void> {
  await runReviewOp(ctx, intent, async (sessionId, expectedReview) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_COMMIT,
      reqSchema: GitCommitRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        expectedReview,
        sessionId,
        message: intent.message,
        includePaths: [...intent.includePaths],
      },
      resSchema: GitCommitResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    ctx.store.setState({ gitLastDetail: res.summary || res.commitSha || null });
    ctx.showToast(
      ctx.i18n.t("web:review.committed", { sha: res.commitSha.slice(0, commitWidth.standard) })
    );
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}
