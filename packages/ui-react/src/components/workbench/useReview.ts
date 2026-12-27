import { searchLimits } from "../../lib/searchLimits";
import { openLinked } from "./RootPicker";
import { useMemo, useState } from "react";
import { openTurn } from "../../lib/turnTab";
import { useI18n } from "../../i18n";
import { type ReviewSource, type ToolOptions } from "@solir/stave";
import type { DiffFileSummary, GitFileStatusSummary } from "@solir/protocol";
import { useSlice } from "../../primitives/StaveContext";
import { matchReview } from "../../primitives/diffReview";
import { useDiffPosition } from "../../primitives/viewPosition";
import { useToolView, useToolKeys } from "../ui/ToolChrome";
import { useReviewLayout, reviewWindow } from "./useReviewLayout";
import { useProjectSearch } from "./useProjectSearch";
import { useToolFind } from "../ui/ToolFind";
import { useReviewComments } from "./useReviewComments";
import { useReviewData } from "./useReviewData";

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
      find.show(false, window.getSelection()?.toString().slice(0, searchLimits.selectionChars));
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

type DiscardTarget = {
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

function reviewSide(
  files: readonly DiffFileSummary[],
  path: string,
  before?: boolean
): "before" | "after" {
  const removed = files.find((item) => item.path === path)?.patch.includes("+++ /dev/null");
  if (before || (before === undefined && removed)) return "before";
  return "after";
}

export function useReview(focusPath = "") {
  const { options, adjust } = useToolView();
  const data = useReviewData(options);
  const { t } = useI18n();
  const comments = useReviewComments(data.historical);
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
  function changeSource(
    source: ReviewSource,
    base = "",
    repository = options.repository ?? "",
    focus = ""
  ) {
    actions.setDiscard(null);
    adjust({
      source,
      base,
      repository,
      focus,
      focusSeed: focusPath,
      collapsed: [],
      expanded: [],
      viewed: [],
    });
  }
  function open(path: string, line?: number, before?: boolean) {
    if (data.snapshot) {
      const id = data.turnId || options.base;
      if (!id) return;
      const selected = {
        sessionId: data.sessionId,
        id,
        side: reviewSide(files, path, before),
        line,
      };
      if (data.source === "commit")
        return openTurn(
          data.dispatch,
          t,
          { ...selected, commit: true, rootKey: options.repository ?? "" },
          { path, openerTabId: tab }
        );
      return openTurn(data.dispatch, t, selected, { path, openerTabId: tab });
    }
    if (options.repository)
      return openLinked(data.dispatch, options.repository, "", { path, line });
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
    changeRepository: (repository: string, focus = "") =>
      changeSource("working", "", repository, focus),
    open,
    ...actions,
    copy,
  };
}

export type Review = ReturnType<typeof useReview>;
