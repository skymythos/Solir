import { matchesWorkspace } from "../state/sessionView";
import {
  ClefOp,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
} from "@solir/protocol";
import { mapDiffFile } from "../clef/catalogMappers";
import { mapGitStatusResponse } from "../clef/workspaceOpsMappers";
import type { StaveState } from "../state/types";
import type { ControllerContext } from "./types";

export function resolveWorkspaceSessionId(
  state: StaveState,
  projectId: string,
  explicitSessionId: string | undefined
): string {
  if (explicitSessionId) return explicitSessionId;
  const active = state.sessions.find((s) => s.id === state.activeSessionId);
  if (active && active.projectId === projectId) return active.id;
  return "";
}

export function requestWorkspaceDiff(ctx: ControllerContext, projectId: string, sessionId: string) {
  return ctx.clef.call({
    op: ClefOp.PROJECT_DIFF,
    reqSchema: ProjectDiffRequestSchema,
    reqInit: { projectId, sessionId },
    resSchema: ProjectDiffResponseSchema,
  });
}

type WorkspacePatch = Pick<StaveState, "diffs"> | Pick<StaveState, "gitStatus">;

async function refreshWorkspaceQuiet(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string,
  read: () => Promise<WorkspacePatch>
): Promise<void> {
  const before = ctx.store.getState();
  if (!matchesWorkspace(before, projectId, sessionId)) return;
  try {
    const patch = await read();
    if (ctx.store.getState().sessionViewKey !== before.sessionViewKey) return;
    ctx.store.setState(patch);
  } catch {
    return;
  }
}

export function refreshDiffQuiet(ctx: ControllerContext, projectId: string, sessionId: string) {
  return refreshWorkspaceQuiet(ctx, projectId, sessionId, async () => {
    const res = await requestWorkspaceDiff(ctx, projectId, sessionId);
    return { diffs: res.files.map(mapDiffFile) };
  });
}

function refreshGitStatusQuiet(ctx: ControllerContext, projectId: string, sessionId: string) {
  return refreshWorkspaceQuiet(ctx, projectId, sessionId, async () => {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STATUS,
      reqSchema: GitStatusRequestSchema,
      reqInit: { projectId, sessionId },
      resSchema: GitStatusResponseSchema,
    });
    return { gitStatus: mapGitStatusResponse(res) };
  });
}

export async function refreshGitStatusAndDiff(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  await Promise.allSettled([
    refreshGitStatusQuiet(ctx, projectId, sessionId),
    refreshDiffQuiet(ctx, projectId, sessionId),
  ]);
}
