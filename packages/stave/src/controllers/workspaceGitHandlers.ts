import {
  ClefOp,
  GitBranchesRequestSchema,
  GitBranchesResponseSchema,
  GitCommitRequestSchema,
  GitCommitResponseSchema,
  GitDiscardRequestSchema,
  GitLogAndSyncRequestSchema,
  GitLogAndSyncResponseSchema,
  GitStageUnstageRequestSchema,
  GitStashRequestSchema,
  GitStashResponseSchema,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  type GitStatusResponse,
} from "@solir/protocol";
import {
  mapGitBranchesResponse,
  mapGitLogAndSyncResponse,
  mapGitStashResponse,
  mapGitStatusResponse,
} from "../clef/workspaceOpsMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";
import { matchesWorkspace } from "../state/sessionView";
import { refreshGitStatusAndDiff, resolveWorkspaceSessionId } from "./workspaceOpsRefresh";

export type WorkspaceGitHandlers = Pick<
  ParsedIntentRegistry,
  | "git.status"
  | "git.stageUnstage"
  | "git.discard"
  | "git.commit"
  | "git.branches"
  | "git.stash"
  | "git.logAndSync"
>;

interface GitOpTarget {
  readonly projectId: string;
  readonly sessionId?: string;
}

async function runGitOp(
  ctx: ControllerContext,
  target: GitOpTarget,
  fallbackError: string,
  task: (sessionId: string) => Promise<void>
): Promise<void> {
  const origin = ctx.store.getState();
  ctx.store.setState({ gitBusy: true });
  try {
    const sessionId = resolveWorkspaceSessionId(
      ctx.store.getState(),
      target.projectId,
      target.sessionId
    );
    await runWithErrorToast(ctx, fallbackError, () => task(sessionId));
  } finally {
    if (origin.sessionViewKey === ctx.store.getState().sessionViewKey)
      ctx.store.setState({ gitBusy: false });
  }
}

function applyPopulatedGitStatus(ctx: ControllerContext, res: GitStatusResponse): void {
  if (!res.isGitRepo && !res.branch && res.files.length === 0) return;
  ctx.store.setState({ gitStatus: mapGitStatusResponse(res) });
}

function resolveBranchDetail(refusedUnmergedWork: boolean, detail: string): string | null {
  if (detail) return detail;
  if (refusedUnmergedWork) return "Branch has unmerged commits";
  return null;
}

function formatCommitToast(summary: string, commitSha: string): string {
  if (summary) return summary;
  if (commitSha) return `Committed ${commitSha}`;
  return "Commit created";
}

async function handleGitStatus(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.status">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to load git status", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STATUS,
      reqSchema: GitStatusRequestSchema,
      reqInit: { projectId: intent.projectId, sessionId },
      resSchema: GitStatusResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    ctx.store.setState({ gitStatus: mapGitStatusResponse(res) });
  });
}

async function handleGitStageUnstage(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.stageUnstage">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to update git staging area", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STAGE_UNSTAGE,
      reqSchema: GitStageUnstageRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId,
        paths: [...intent.paths],
        stage: intent.stage,
        all: intent.all,
        patch: intent.patch ?? "",
      },
      resSchema: GitStatusResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    applyPopulatedGitStatus(ctx, res);
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}

async function handleGitDiscard(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.discard">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to discard git changes", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_DISCARD,
      reqSchema: GitDiscardRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId,
        paths: [...intent.paths],
        includeUntracked: intent.includeUntracked,
      },
      resSchema: GitStatusResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    applyPopulatedGitStatus(ctx, res);
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}

async function handleGitCommit(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.commit">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to create git commit", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_COMMIT,
      reqSchema: GitCommitRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId,
        message: intent.message,
        amend: intent.amend,
      },
      resSchema: GitCommitResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    ctx.store.setState({ gitLastDetail: res.summary || res.commitSha || null });
    ctx.showToast(formatCommitToast(res.summary, res.commitSha));
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}

async function handleGitBranches(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.branches">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to update git branches", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_BRANCHES,
      reqSchema: GitBranchesRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId,
        action: intent.action,
        branchName: intent.branchName ?? "",
        startPoint: intent.startPoint ?? "",
        force: intent.force,
      },
      resSchema: GitBranchesResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    const mapped = mapGitBranchesResponse(res);
    const detail = resolveBranchDetail(mapped.refusedUnmergedWork, mapped.detail);
    ctx.store.setState({ gitBranches: mapped.branches, gitLastDetail: detail });
    if (mapped.refusedUnmergedWork) {
      ctx.showToast(detail ?? "Branch has unmerged commits");
      return;
    }
    if (intent.action === "list") return;
    if (detail) ctx.showToast(detail);
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}

async function handleGitStash(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.stash">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to update git stash", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STASH,
      reqSchema: GitStashRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId,
        action: intent.action,
        message: intent.message ?? "",
        ref: intent.ref ?? "",
      },
      resSchema: GitStashResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    const mapped = mapGitStashResponse(res);
    ctx.store.setState({ gitStashes: mapped.entries, gitLastDetail: mapped.detail || null });
    if (intent.action === "list") return;
    if (mapped.detail) ctx.showToast(mapped.detail);
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}

async function handleGitLogAndSync(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"git.logAndSync">
): Promise<void> {
  await runGitOp(ctx, intent, "Failed to sync git history", async (sessionId) => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_LOG_AND_SYNC,
      reqSchema: GitLogAndSyncRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId,
        action: intent.action,
        limit: intent.limit,
      },
      resSchema: GitLogAndSyncResponseSchema,
    });
    if (!matchesWorkspace(ctx.store.getState(), intent.projectId, sessionId)) return;
    const mapped = mapGitLogAndSyncResponse(res);
    ctx.store.setState((s) => {
      let nextCommits = s.gitCommits;
      if (intent.action === "log" || mapped.commits.length > 0) {
        nextCommits = mapped.commits;
      }
      return { gitCommits: nextCommits, gitLastDetail: mapped.detail || null };
    });
    if (intent.action === "log") return;
    if (mapped.detail) ctx.showToast(mapped.detail);
    await refreshGitStatusAndDiff(ctx, intent.projectId, sessionId);
  });
}

export function createWorkspaceGitHandlers(ctx: ControllerContext): WorkspaceGitHandlers {
  return {
    "git.status": (intent) => handleGitStatus(ctx, intent),
    "git.stageUnstage": (intent) => handleGitStageUnstage(ctx, intent),
    "git.discard": (intent) => handleGitDiscard(ctx, intent),
    "git.commit": (intent) => handleGitCommit(ctx, intent),
    "git.branches": (intent) => handleGitBranches(ctx, intent),
    "git.stash": (intent) => handleGitStash(ctx, intent),
    "git.logAndSync": (intent) => handleGitLogAndSync(ctx, intent),
  };
}
