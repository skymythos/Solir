import { useCallback } from "react";
import { reviewSelection, scopedReview, type StaveState, type ToolOptions } from "@solir/stave";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { writableCopy } from "./treeEntries";
import type { DiffFileSummary } from "@solir/protocol";
const emptyFiles: readonly DiffFileSummary[] = [];
function selectedReview<S extends { key: string }>(snapshot: S | undefined, key: string) {
  if (snapshot?.key === key) return snapshot;
}
function needsReview(current: StaveState["review"], busy: boolean) {
  return !busy && (!current || current.status === "stale");
}
function useReviewSnapshot(options: ToolOptions, privateCopy: boolean, busy: boolean) {
  const diffs = useSlice((s) => s.diffs);
  const snapshot = useSlice((s) => s.review);
  const tab = useSlice((s) => s.workspaceTabs.find((row) => row.id === s.activeWorkspaceTabId));
  const sessionId = useSlice((s) => tab?.turn?.sessionId ?? s.activeSessionId);
  const latest = useSlice((s) => s.sessions.find((row) => row.id === sessionId)?.latestRun);
  const { key, source, historical } = reviewSelection(options, tab, latest);
  const scoped = historical || scopedReview(options, privateCopy);
  const current = selectedReview(snapshot, key);
  let readKey;
  if (needsReview(current, busy)) readKey = key;
  let files = diffs;
  let phase: NonNullable<typeof snapshot>["status"] = "ready";
  if (scoped) {
    files = current?.files ?? emptyFiles;
    phase = current?.status ?? "loading";
    if (phase === "stale") phase = "loading";
  }
  const { context, media } = current || {};
  return {
    key,
    media,
    context,
    scoped,
    source,
    readKey,
    files,
    phase,
    current,
    historical,
    sessionId,
  };
}

function useReviewAccess(
  current: ReturnType<typeof useReviewSnapshot>["current"],
  historical: boolean,
  privateCopy: boolean
) {
  const fallback = useSlice((s) => s.gitStatus);
  let status = current?.git ?? fallback;
  if (historical) status = null;
  const writable = !historical && privateCopy && !!current?.revision;
  const reviewId = current?.id ?? "";
  const shouldLoadStatus = !historical && !status;
  return { status, writable, reviewId, shouldLoadStatus };
}
function resolveReviewRepo(
  projectIsRepo: boolean | undefined,
  privateCopy: boolean,
  sessionHasWorktree: boolean
): boolean | undefined {
  if (projectIsRepo || privateCopy || sessionHasWorktree) return true;
  return projectIsRepo;
}

export function useReviewData(options: ToolOptions) {
  const dispatch = useDispatch();
  const projectId = useSlice((s) => s.activeProjectId);
  const projectIsRepo = useSlice(
    (s) => s.projects.find((item) => item.id === s.activeProjectId)?.isGitRepo
  );
  const busy = useSlice((s) => s.gitBusy);
  const privateCopy = useSlice(writableCopy);
  const {
    key,
    media,
    context,
    scoped,
    source,
    readKey,
    files,
    phase,
    current,
    historical,
    sessionId,
  } = useReviewSnapshot(options, privateCopy, busy);
  const sessionHasWorktree = useSlice((s) => {
    const sess = s.sessions.find((row) => row.id === sessionId);
    return Boolean(sess?.worktreePath) || sess?.worktreeMode === "linked";
  });
  const isRepo = resolveReviewRepo(projectIsRepo, privateCopy, sessionHasWorktree);
  const shouldLoadGitStatus = Boolean(projectIsRepo) || privateCopy;
  const { status, writable, reviewId, shouldLoadStatus } = useReviewAccess(
    current,
    historical,
    privateCopy
  );
  const read = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !projectId) return;
      if (shouldLoadGitStatus && shouldLoadStatus) void dispatch({ kind: "git.status", projectId });
      if (scoped && readKey) void dispatch({ kind: "review.read" });
    },
    [dispatch, scoped, readKey, shouldLoadStatus, projectId, shouldLoadGitStatus]
  );
  const refresh = () => {
    if (!projectId) return;
    if (!historical && shouldLoadGitStatus) void dispatch({ kind: "git.status", projectId });
    if (scoped) return void dispatch({ kind: "review.read" });
    void dispatch({ kind: "project.refreshDiff", projectId });
  };
  return {
    projectId,
    status,
    isRepo,
    context,
    media,
    busy: busy || phase !== "ready",
    files,
    source,
    phase,
    read,
    refresh,
    dispatch,
    writable,
    privateCopy: privateCopy && !historical,
    historical,
    sessionId,
    snapshot: ["turn", "last-turn", "commit"].includes(source),
    turnId: current?.turnId,
    reviewId,
    revision: current?.revision,
    key,
  };
}
