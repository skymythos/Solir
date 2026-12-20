import { matchesWorkspace } from "../state/sessionView";
import {
  ClefOp,
  GitStatusRequestSchema,
  GitStatusResponseSchema,
  ListFilesRequestSchema,
  ListFilesResponseSchema,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  type WorkspaceFileNode,
} from "@solir/protocol";
import { mapDiffFile } from "../clef/catalogMappers";
import { mapGitStatusResponse } from "../clef/workspaceOpsMappers";
import type { StaveState } from "../state/store";
import type { ControllerContext } from "./types";

function mapFileNodeKind(isDir: boolean): WorkspaceFileNode["kind"] {
  if (isDir) return "directory";
  return "file";
}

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

export async function refreshProjectFilesQuiet(
  ctx: ControllerContext,
  projectId: string
): Promise<void> {
  const state = ctx.store.getState();
  const sessionId = resolveWorkspaceSessionId(state, projectId, undefined);
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_LIST_FILES,
      reqSchema: ListFilesRequestSchema,
      reqInit: { projectId, sessionId, relPath: "" },
      resSchema: ListFilesResponseSchema,
    });
    if (ctx.store.getState().sessionViewKey !== state.sessionViewKey) return;
    ctx.store.setState({
      files: res.files.map((f) => ({
        path: f.path,
        name: f.name,
        kind: mapFileNodeKind(f.isDir),
        size: Number(f.size),
        language: f.language || undefined,
      })),
    });
  } catch {
    return;
  }
}

export function requestWorkspaceDiff(ctx: ControllerContext, projectId: string, sessionId: string) {
  return ctx.clef.call({
    op: ClefOp.PROJECT_DIFF,
    reqSchema: ProjectDiffRequestSchema,
    reqInit: { projectId, sessionId },
    resSchema: ProjectDiffResponseSchema,
  });
}

export async function refreshDiffQuiet(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  const before = ctx.store.getState();
  if (!matchesWorkspace(before, projectId, sessionId)) return;
  try {
    const res = await requestWorkspaceDiff(ctx, projectId, sessionId);
    if (ctx.store.getState().sessionViewKey !== before.sessionViewKey) return;
    ctx.store.setState({ diffs: res.files.map(mapDiffFile) });
  } catch {
    return;
  }
}

export async function refreshGitStatusQuiet(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  const before = ctx.store.getState();
  if (!matchesWorkspace(before, projectId, sessionId)) return;
  try {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STATUS,
      reqSchema: GitStatusRequestSchema,
      reqInit: { projectId, sessionId },
      resSchema: GitStatusResponseSchema,
    });
    if (ctx.store.getState().sessionViewKey !== before.sessionViewKey) return;
    ctx.store.setState({ gitStatus: mapGitStatusResponse(res) });
  } catch {
    return;
  }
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
