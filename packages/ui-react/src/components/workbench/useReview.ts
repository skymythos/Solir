import { useCallback, useMemo, useState } from "react";
import { reviewKey, scopedReview, type ReviewSource, type ToolOptions } from "@solir/stave";
import type { DiffFileSummary, GitFileStatusSummary } from "@solir/protocol";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { matchReview } from "../../primitives/diffReview";
import { useDiffPosition } from "../../primitives/viewPosition";
import { useToolView, useToolKeys } from "./ToolChrome";
import { useReviewLayout, reviewWindow } from "./useReviewLayout";
import { useProjectSearch } from "./useProjectSearch";
import { useToolFind } from "./ToolFind";
import { useReviewComments } from "./useReviewComments";
import { writableCopy } from "./treeEntries";

const emptyFiles: readonly DiffFileSummary[] = [];
function focusedPath(options: ToolOptions, focusPath = "", files: readonly DiffFileSummary[]) {
  let selected = focusPath;
  if (options.focusSeed === focusPath) selected = options.focus ?? "";
  return files.find((item) => item.path === selected)?.path;
}

export function inIndex(file: GitFileStatusSummary) {
  return !file.conflicted && !file.untracked && !!file.stagedCode.trim() && file.stagedCode !== ".";
}

export function inWorktree(file: GitFileStatusSummary) {
  if (file.conflicted) return false;
  return file.untracked || (!!file.unstagedCode.trim() && file.unstagedCode !== ".");
}

function selectedReview<S extends { key: string }>(snapshot: S | undefined, key: string) {
  if (snapshot?.key === key) return snapshot;
}
function needsReview(current: { status: string } | undefined, busy: boolean) {
  return !busy && (!current || current.status === "stale");
}
function useReviewSnapshot(options: ToolOptions, privateCopy: boolean, busy: boolean) {
  const diffs = useSlice((s) => s.diffs);
  const snapshot = useSlice((s) => s.review);
  const source = options.source ?? "session";
  const key = reviewKey(options);
  const scoped = scopedReview(options, privateCopy);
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
  return { key, media, context, scoped, source, readKey, files, phase, current };
}

function useReviewData(options: ToolOptions) {
  const dispatch = useDispatch();
  const projectId = useSlice((s) => s.activeProjectId);
  const fallback = useSlice((s) => s.gitStatus);
  const isRepo = useSlice(
    (s) => s.projects.find((item) => item.id === s.activeProjectId)?.isGitRepo
  );
  const busy = useSlice((s) => s.gitBusy);
  const privateCopy = useSlice(writableCopy);
  const { key, media, context, scoped, source, readKey, files, phase, current } = useReviewSnapshot(
    options,
    privateCopy,
    busy
  );
  const status = current?.git ?? fallback;
  const writable = privateCopy && !!current?.revision;
  const reviewId = current?.id ?? "";
  const shouldLoadStatus = isRepo && !status;
  const read = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !projectId) return;
      if (shouldLoadStatus) void dispatch({ kind: "git.status", projectId });
      if (scoped && readKey) void dispatch({ kind: "review.read" });
    },
    [dispatch, scoped, readKey, shouldLoadStatus, projectId]
  );
  const refresh = () => {
    if (!projectId) return;
    if (isRepo) void dispatch({ kind: "git.status", projectId });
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
    privateCopy,
    reviewId,
    revision: current?.revision,
    key,
  };
}

function useReviewFind(
  files: readonly DiffFileSummary[],
  options: ToolOptions,
  context: ReturnType<typeof useReviewData>["context"]
) {
  const find = useToolFind();
  const projectSearch = useProjectSearch(find.close);
  const query = (find.open && find.flags.query) || "";
  const { sensitive } = find.flags;
  const matches = useMemo(
    () =>
      matchReview(
        files,
        { query, sensitive, whole: false, regex: false },
        options.hideImports,
        context
      ),
    [files, query, sensitive, options.hideImports, context]
  );
  const active = matches.hits[Math.min(find.position, matches.hits.length - 1)];
  const keys = useToolKeys((event) => {
    if (!(event.metaKey || event.ctrlKey)) return false;
    const key = event.key.toLowerCase();

    if (key === "f" && !event.shiftKey) {
      find.show(false, window.getSelection()?.toString().slice(0, 256));
      return true;
    }
    if (key !== "g" || !find.open) return false;
    let delta = 1;
    if (event.shiftKey) delta = -1;
    find.step(delta, matches.hits.length);
    return true;
  });
  return { find, active, matches, keys, projectSearch };
}

export type DiscardTarget = {
  paths: readonly string[];
  untracked: boolean;
  patch?: string;
  all?: boolean;
};

function selectedDiscard(pending: (DiscardTarget & { reviewId: string }) | null, reviewId: string) {
  if (pending?.reviewId === reviewId) return pending;
  return null;
}

function useReviewActions(data: ReturnType<typeof useReviewData>) {
  const [pending, setPending] = useState<(DiscardTarget & { reviewId: string }) | null>(null);
  const { reviewId } = data;
  const discard = selectedDiscard(pending, reviewId);
  function setDiscard(target: DiscardTarget | null) {
    if (!target) return setPending(null);
    setPending({ ...target, reviewId });
  }
  function stage(shouldStage: boolean, paths: readonly string[]) {
    if (!data.projectId || !paths.length || data.busy) return;
    void data.dispatch({
      kind: "git.stageUnstage",
      reviewId,
      projectId: data.projectId,
      stage: shouldStage,
      paths,
    });
  }
  function hunk(path: string, patch: string, action: "stage" | "unstage" | "discard") {
    if (!data.projectId || data.busy) return;
    void data.dispatch({
      kind: "git.changeHunk",
      reviewId,
      projectId: data.projectId,
      path,
      patch,
      action,
    });
  }
  function confirm() {
    if (!discard || !data.projectId || data.busy) return;
    setDiscard(null);
    if (discard.patch && discard.paths[0]) return hunk(discard.paths[0], discard.patch, "discard");
    void data.dispatch({
      kind: "git.discard",
      reviewId,
      projectId: data.projectId,
      paths: discard.paths,
      includeUntracked: discard.untracked,
    });
  }
  return { stage, hunk, discard, setDiscard, confirm };
}

export function useReview(focusPath = "") {
  const { options, adjust } = useToolView();
  const data = useReviewData(options);
  const comments = useReviewComments();
  const { files } = data;
  const tab = useSlice((s) => s.activeWorkspaceTabId);
  const chosen = focusedPath(options, focusPath, files);
  const layout = useReviewLayout(options);
  const review = useMemo(() => reviewWindow(files, chosen), [files, chosen]);
  const find = useReviewFind(review.visible, options, data.context);
  const stamp = useMemo(
    () => JSON.stringify(files.map((file) => [file.path, file.added, file.deleted])),
    [files]
  );
  const viewport = useDiffPosition(stamp, JSON.stringify([tab, data.key, review.path]));
  const actions = useReviewActions(data);
  function select(path = "") {
    adjust({
      focus: path,
      focusSeed: focusPath,
      collapsed: options.collapsed?.filter((item) => item !== path) ?? [],
    });
  }
  function changeSource(source: ReviewSource, base = "") {
    actions.setDiscard(null);
    adjust({
      source,
      base,
      focus: "",
      focusSeed: focusPath,
      collapsed: [],
      expanded: [],
      viewed: [],
    });
  }
  function open(path: string, line?: number) {
    void data.dispatch({
      kind: "project.readFile",
      path,
      projectId: data.projectId ?? undefined,
      line,
    });
  }
  function copy(text: string, label: string) {
    void data.dispatch({ kind: "ui.copyText", text, label });
  }
  return {
    ...data,
    ...find,
    comments,
    options,
    adjust,
    ...review,
    ...layout,
    viewport,
    select,
    changeSource,
    open,
    ...actions,
    copy,
  };
}

export type Review = ReturnType<typeof useReview>;
