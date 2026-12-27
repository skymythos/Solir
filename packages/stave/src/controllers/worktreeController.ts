import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";
import {
  ClefOp,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  WorktreeCreateRequestSchema,
  WorktreeCreateResponseSchema,
  WorktreeDeleteRequestSchema,
  WorktreeDeleteResponseSchema,
  WorktreeListRequestSchema,
  WorktreeListResponseSchema,
} from "@solir/protocol";
import { mapDiffFile, mapWorktreeInfo } from "../clef/catalogMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";

type WorktreeHandlers = Pick<
  ParsedIntentRegistry,
  | "worktree.list"
  | "worktree.create"
  | "worktree.delete"
  | "worktree.select"
  | "project.refreshDiff"
>;

async function handleListWorktrees(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"worktree.list">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to list worktrees", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.WORKTREE_LIST,
      reqSchema: WorktreeListRequestSchema,
      reqInit: { projectId: intent.projectId },
      resSchema: WorktreeListResponseSchema,
    });
    const worktrees = res.worktrees.map(mapWorktreeInfo);
    ctx.store.setState((s) => ({
      worktreesByProjectId: {
        ...s.worktreesByProjectId,
        [intent.projectId]: worktrees,
      },
    }));
  });
}

async function handleCreateWorktree(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"worktree.create">
): Promise<void> {
  ctx.store.setState({ worktreeBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to create worktree", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.WORKTREE_CREATE,
        reqSchema: WorktreeCreateRequestSchema,
        reqInit: {
          projectId: intent.projectId,
          name: intent.name,
          branch: intent.branch ?? "",
          baseRef: intent.baseRef ?? "",
        },
        resSchema: WorktreeCreateResponseSchema,
      });
      if (!res.worktree) return;
      const created = mapWorktreeInfo(res.worktree);
      ctx.store.setState((s) => {
        const existing = s.worktreesByProjectId[intent.projectId] ?? [];
        const filtered = existing.filter((w) => w.id !== created.id);
        return {
          worktreesByProjectId: {
            ...s.worktreesByProjectId,
            [intent.projectId]: [...filtered, created],
          },
          activeWorktreePathByProjectId: {
            ...s.activeWorktreePathByProjectId,
            [intent.projectId]: created.path,
          },
        };
      });
      ctx.showToast(`Created worktree "${created.branch || created.id}"`);
    });
  } finally {
    ctx.store.setState({ worktreeBusy: false });
  }
}

async function handleDeleteWorktree(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"worktree.delete">
): Promise<void> {
  ctx.store.setState({ worktreeBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to remove worktree", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.WORKTREE_DELETE,
        reqSchema: WorktreeDeleteRequestSchema,
        reqInit: {
          projectId: intent.projectId,
          worktreeId: intent.worktreeId ?? "",
          path: intent.path ?? "",
          force: intent.force,
        },
        resSchema: WorktreeDeleteResponseSchema,
      });
      if (!res.deleted) return;
      ctx.store.setState((s) => {
        const existing = s.worktreesByProjectId[intent.projectId] ?? [];
        const nextList = existing.filter((w) => w.id !== res.worktreeId && w.path !== res.path);
        const nextActivePaths = { ...s.activeWorktreePathByProjectId };
        if (nextActivePaths[intent.projectId] === res.path) {
          delete nextActivePaths[intent.projectId];
        }
        return {
          worktreesByProjectId: {
            ...s.worktreesByProjectId,
            [intent.projectId]: nextList,
          },
          activeWorktreePathByProjectId: nextActivePaths,
        };
      });
      ctx.showToast("Worktree removed");
    });
  } finally {
    ctx.store.setState({ worktreeBusy: false });
  }
}

async function handleRefreshDiff(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.refreshDiff">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to refresh project diff", async () => {
    const state = ctx.store.getState();
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_DIFF,
      reqSchema: ProjectDiffRequestSchema,
      reqInit: {
        projectId: intent.projectId,
        sessionId: resolveWorkspaceSessionId(state, intent.projectId, intent.sessionId),
      },
      resSchema: ProjectDiffResponseSchema,
    });
    if (ctx.store.getState().sessionViewKey !== state.sessionViewKey) return;
    if (intent.sessionId && intent.sessionId !== state.activeSessionId) return;
    ctx.store.setState({ diffs: res.files.map(mapDiffFile) });
  });
}

export function createWorktreeHandlers(ctx: ControllerContext): WorktreeHandlers {
  return {
    "worktree.list": (intent) => handleListWorktrees(ctx, intent),
    "worktree.create": (intent) => handleCreateWorktree(ctx, intent),
    "worktree.delete": (intent) => handleDeleteWorktree(ctx, intent),
    "worktree.select": (intent) => {
      ctx.store.setState((s) => ({
        activeWorktreePathByProjectId: {
          ...s.activeWorktreePathByProjectId,
          [intent.projectId]: intent.path,
        },
      }));
    },
    "project.refreshDiff": (intent) => handleRefreshDiff(ctx, intent),
  };
}
