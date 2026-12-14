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
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_LIST_FILES,
      reqSchema: ListFilesRequestSchema,
      reqInit: { projectId, relPath: "" },
      resSchema: ListFilesResponseSchema,
    });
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

export async function refreshDiffQuiet(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_DIFF,
      reqSchema: ProjectDiffRequestSchema,
      reqInit: { projectId, sessionId },
      resSchema: ProjectDiffResponseSchema,
    });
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
  try {
    const res = await ctx.clef.call({
      op: ClefOp.GIT_STATUS,
      reqSchema: GitStatusRequestSchema,
      reqInit: { projectId, sessionId },
      resSchema: GitStatusResponseSchema,
    });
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
