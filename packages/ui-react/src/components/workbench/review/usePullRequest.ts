import { webScheme } from "@solir/stave";
import { openPullRequestState } from "@solir/protocol";
import { useCallback } from "react";
import type { ComposerReference } from "@solir/stave";
import type { GitHubReview } from "@solir/protocol";
import { useI18n } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";

function reviewLocked(view: ReviewModelInput) {
  return Boolean(
    view?.pending || view?.problem || view?.data?.status?.state !== openPullRequestState
  );
}
type ReviewModelInput = import("@solir/stave").StaveState["pullRequest"];
export function usePullRequest() {
  const dispatch = useDispatch();
  const { t, locale } = useI18n();
  const viewKey = useSlice((s) => s.sessionViewKey);
  const view = useSlice((s) => s.pullRequest);
  const project = useSlice((s) => s.activeProjectId);
  const unavailable = useSlice((s) =>
    s.sessions.some(
      (x) =>
        x.id === s.activeSessionId && (x.archived || !!x.sshHostId || x.executionEnv === "remote")
    )
  );
  const canAdd = useSlice((s) => !s.composerReview && !s.composerSending);
  const mode = useSlice((s) => s.workspaceLayoutMode);
  const wide = useSlice((s) => s.capabilities.viewportClass === "wide");
  const collapsed = useSlice((s) => s.fullComposerCollapsed);
  const revision = view?.data?.revision;
  const refresh = useCallback(
    () => void dispatch({ kind: "githubPr.review", action: "load", viewKey }),
    [dispatch, viewKey]
  );
  const load = useCallback(
    (node: HTMLElement | null) => {
      if (node && project && !unavailable) refresh();
    },
    [refresh, project, unavailable]
  );
  const needsFiles = Boolean(
    view?.data?.files.length && !view.data.filesLoaded && !view.pending && !view.problem
  );
  const loadFiles = useCallback(
    (node: HTMLElement | null) => {
      if (!node || !needsFiles) return;
      void dispatch({ kind: "githubPr.review", action: "files", viewKey, revision });
    },
    [dispatch, needsFiles, viewKey, revision]
  );
  const run = (
    action: "reply" | "edit" | "cancel" | "reopen" | "resolve",
    threadId: string,
    body?: string
  ) => void dispatch({ kind: "githubPr.review", action, threadId, body, revision, viewKey });
  const add = (reference: ComposerReference) => {
    if (!canAdd || !revision || view?.pending) return;
    void dispatch({ kind: "githubPr.review", action: "add", reference, revision, viewKey });
    if (!wide) void dispatch({ kind: "workspace.setLayoutMode", mode: "chat" });
    if (mode === "full" && collapsed)
      void dispatch({ kind: "workspace.setFullComposerCollapsed", collapsed: false });
  };
  const open = (path: string, line?: number) => {
    if (project) void dispatch({ kind: "project.readFile", projectId: project, path, line });
  };
  return {
    view,
    locale,
    project,
    unavailable,
    refresh,
    load,
    loadFiles,
    run,
    add,
    open,
    t,
    canAdd: canAdd && !view?.pending,
    locked: reviewLocked(view),
  };
}
export type ReviewModel = ReturnType<typeof usePullRequest>;
export type ReviewProps = { readonly m: ReviewModel; readonly pr: GitHubReview };

export function prLabel(pr: GitHubReview) {
  return pr.repository + "#" + pr.status?.number;
}

export function reviewLink(text: string) {
  try {
    const url = new URL(text);
    if (url.protocol === webScheme.https && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
  return;
}
