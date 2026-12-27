import { ClefOp, ProjectDiffRequestSchema, ProjectDiffResponseSchema } from "@solir/protocol";
import { isClefRpcError } from "../clef/errors";
import { reviewSelection } from "../state/turnReview";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { mapGitStatusResponse } from "../clef/workspaceOpsMappers";
import { mapDiffFile } from "../clef/catalogMappers";
import type { StaveState } from "../state/types";
import { writableCopy } from "../state/reviewState";
import {
  activeToolOptions,
  scopedReview,
  type ReviewContext,
  type ReviewSnapshot,
} from "../state/toolViews";
import type { ControllerContext } from "./types";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";

const previewCacheBytes = 6 * 1024 * 1024;

type Expand = ParsedIntentByKind<"review.context">;
function selectedBase(source: string, base = "") {
  if (source === "commit") return { commitSha: base, baseBranch: "" };
  if (source === "branch") return { baseBranch: base, commitSha: "" };
  return { commitSha: "", baseBranch: "" };
}

type VersionRequest = {
  projectId: string;
  source: string;
  turnId?: string;
  rootKey: string;
  commitSha: string;
};
export function sameVersion(request: VersionRequest, response: VersionRequest) {
  if (request.projectId !== response.projectId || request.source !== response.source) return false;
  if (request.turnId && request.turnId !== response.turnId) return false;
  return (
    request.rootKey === (response.rootKey ?? "") && request.commitSha === (response.commitSha ?? "")
  );
}
function reviewTarget(state: StaveState) {
  const projectId = state.activeProjectId;
  if (!projectId || state.workbenchTab !== "diff") return;
  const tab = state.workspaceTabs.find((item) => item.id === state.activeWorkspaceTabId);
  const sessionId = resolveWorkspaceSessionId(state, projectId, tab?.turn?.sessionId);
  const session = state.sessions.find((row) => row.id === sessionId);
  const options = activeToolOptions(state);
  const { ignoreWhitespace, fullContext } = options;
  const { source, key, historical, turnId } = reviewSelection(options, tab, session?.latestRun);
  const { commitSha, baseBranch } = selectedBase(source, options.base);
  const rootKey = options.repository ?? "";
  if (rootKey === "all") return;
  return {
    key,
    historical,
    scoped: historical || scopedReview(options, writableCopy(state)),
    request: {
      projectId,
      sessionId,
      source,
      turnId,
      baseBranch,
      rootKey,
      commitSha,
      ignoreWhitespace,
      fullContext,
    },
  };
}

type Target = NonNullable<ReturnType<typeof reviewTarget>>;

function gitReview(
  response: import("@solir/protocol").MessageShape<typeof ProjectDiffResponseSchema>,
  files: ReturnType<typeof mapDiffFile>[]
) {
  const { reviewRevision: revision, reviewStatus: git } = response;
  if (!git?.isGitRepo || !git.branch || !git.headSha || !/^[a-f0-9]{64}$/.test(revision))
    return { files };
  return { files, revision, git: mapGitStatusResponse(git) };
}
async function getFiles(ctx: ControllerContext, target: Target, contextPath = "") {
  const reqInit = { ...target.request, contextPath };
  if (contextPath) reqInit.fullContext = true;
  const response = await ctx.clef.call({
    op: ClefOp.PROJECT_DIFF,
    reqSchema: ProjectDiffRequestSchema,
    reqInit,
    resSchema: ProjectDiffResponseSchema,
  });
  if (!sameVersion(reqInit, response)) return;
  const files = response.files.map(mapDiffFile);
  if (reqInit.rootKey || reqInit.commitSha) return { files };
  if (target.historical) {
    if (!response.turnId) return;
    return { files, turnId: response.turnId };
  }
  return gitReview(response, files);
}

export async function loadReview(ctx: ControllerContext) {
  const state = ctx.store.getState();
  const target = reviewTarget(state);
  if (!target?.scoped) return;
  const id = globalThis.crypto.randomUUID();
  const { key } = target;
  const previous = state.review;
  const retained = (previous?.key === key && previous.files) || [];
  const finish = (
    status: ReviewSnapshot["status"],
    result: Pick<ReviewSnapshot, "files" | "revision" | "git" | "turnId"> = { files: retained }
  ) =>
    ctx.store.setState((current) => {
      if (
        current.review?.id !== id ||
        current.review.status !== "loading" ||
        current.sessionViewKey !== state.sessionViewKey
      )
        return current;
      return { review: { id, key, historical: target.historical, status, ...result } };
    });
  ctx.store.setState({
    review: { id, key, historical: target.historical, status: "loading", files: retained },
  });
  try {
    const result = await getFiles(ctx, target);
    if (!result) return finish("unsupported");
    finish("ready", result);
  } catch (error) {
    if (isClefRpcError(error) && error.reason === "SNAPSHOT_UNAVAILABLE")
      return finish("unavailable", { files: [] });
    finish("failed");
  }
}

function getSnapshot(state: StaveState, target: Target): ReviewSnapshot | undefined {
  if (state.review?.key === target.key) return state.review;
  if (target.scoped) return;
  return {
    id: globalThis.crypto.randomUUID(),
    key: target.key,
    files: state.diffs,
    status: "ready",
  };
}

function expanded(item: ReviewContext, patch: string): ReviewContext {
  const edges = new Map(item.edges);
  const { gap, direction } = item;
  const current = edges.get(gap) ?? { up: 0, down: 0 };
  if (direction === "all") edges.set(gap, { up: Number.MAX_SAFE_INTEGER, down: 0 });
  if (direction !== "all") edges.set(gap, { ...current, [direction]: current[direction] + 20 });
  return { ...item, status: "ready", patch, edges };
}

function withContext(snapshot: ReviewSnapshot, path: string, item: ReviewContext): ReviewSnapshot {
  const entries = new Map(snapshot.context);
  entries.delete(path);
  entries.set(path, item);
  let used = 0;
  for (const [name, entry] of [...entries].toReversed()) {
    used += entry.patch.length;
    if (used > previewCacheBytes && name !== path) entries.delete(name);
  }
  return { ...snapshot, context: entries };
}

function pending(intent: Expand): ReviewContext {
  return {
    id: globalThis.crypto.randomUUID(),
    gap: intent.gap,
    direction: intent.direction,
    status: "loading",
    patch: "",
    edges: new Map(),
  };
}

export function selectReview(ctx: ControllerContext, path: string) {
  const state = ctx.store.getState();
  const target = reviewTarget(state);
  if (!target) return;
  const snapshot = getSnapshot(state, target);
  if (snapshot?.status !== "ready" || !snapshot.files.some((file) => file.path === path)) return;
  if (snapshot.turnId) target.request.turnId = snapshot.turnId;
  return { state, target, snapshot };
}

async function contextPatch(ctx: ControllerContext, target: Target, path: string) {
  const result = await getFiles(ctx, target, path);
  return result?.files.find((file) => file.path === path)?.patch;
}

export async function expandReview(ctx: ControllerContext, intent: Expand) {
  const { path, gap, direction } = intent;
  const selected = selectReview(ctx, path);
  if (!selected || selected.target.request.fullContext) return;
  const { state, target, snapshot } = selected;
  const existing = snapshot.context?.get(path);
  if (existing?.status === "loading") return;
  if (existing?.status === "ready") {
    const next = expanded({ ...existing, gap, direction }, existing.patch);
    ctx.store.setState({ review: withContext(snapshot, path, next) });
    return;
  }
  const item = pending(intent);
  ctx.store.setState({ review: withContext(snapshot, path, item) });
  const finish = (patch?: string) =>
    ctx.store.setState((current) => {
      const review = current.review;
      if (
        review?.context?.get(path)?.id !== item.id ||
        current.sessionViewKey !== state.sessionViewKey
      )
        return current;
      let next: ReviewContext = { ...item, status: "failed" };
      if (patch) next = expanded(item, patch);
      return { review: withContext(review, path, next) };
    });
  try {
    finish(await contextPatch(ctx, target, path));
  } catch {
    finish();
  }
}
