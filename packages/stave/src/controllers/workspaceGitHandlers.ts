import {
  ClefOp,
  GitBranchesRequestSchema,
  GitBranchesResponseSchema,
  GitLogAndSyncRequestSchema,
  GitLogAndSyncResponseSchema,
  GitStashRequestSchema,
  GitStashResponseSchema,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
} from "@solir/protocol";
import {
  mapGitBranchesResponse,
  mapGitLogAndSyncResponse,
  mapGitStashResponse,
  mapGitStatusResponse,
} from "../clef/workspaceOpsMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import {
  handleGitHunk,
  handleGitStageUnstage,
  handleGitDiscard,
  handleGitCommit,
  runGitOp,
} from "./workspaceGitMutations";
import { type ControllerContext } from "./types";
import { matchesWorkspace } from "../state/sessionView";
import { refreshGitStatusAndDiff } from "./workspaceOpsRefresh";

export type WorkspaceGitHandlers = Pick<
  ParsedIntentRegistry,
  | "git.status"
  | "git.stageUnstage"
  | "git.changeHunk"
  | "git.discard"
  | "git.commit"
  | "git.branches"
  | "git.stash"
  | "git.logAndSync"
>;

function resolveBranchDetail(refusedUnmergedWork: boolean, detail: string): string | null {
  if (detail) return detail;
  if (refusedUnmergedWork) return "Branch has unmerged commits";
  return null;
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
    "git.changeHunk": (intent) => handleGitHunk(ctx, intent),
    "git.discard": (intent) => handleGitDiscard(ctx, intent),
    "git.commit": (intent) => handleGitCommit(ctx, intent),
    "git.branches": (intent) => handleGitBranches(ctx, intent),
    "git.stash": (intent) => handleGitStash(ctx, intent),
    "git.logAndSync": (intent) => handleGitLogAndSync(ctx, intent),
  };
}
