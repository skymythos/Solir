import type { StaveState } from "./types";
import type { DiffFileSummary } from "@solir/protocol";
import { activeToolOptions, scopedReview } from "./toolViews";

export function writableCopy(state: StaveState) {
  const session = state.sessions.find((item) => item.id === state.activeSessionId);
  if (!session?.worktreePath || session.archived || session.worktreeMode !== "worktree")
    return false;
  const project = state.projects.find((item) => item.id === state.activeProjectId);
  return (
    project?.id === session.projectId && project?.mainSessionId !== session.id && !project?.archived
  );
}

function sameChanges(a: readonly DiffFileSummary[], b: readonly DiffFileSummary[]) {
  if (a.length !== b.length) return false;
  return a.every((item, i) => {
    const next = b[i];
    return (
      next?.path === item.path &&
      next.added === item.added &&
      next.deleted === item.deleted &&
      next.generated === item.generated &&
      next.patch === item.patch
    );
  });
}

export function invalidateReview(
  state: StaveState,
  previous: readonly DiffFileSummary[]
): StaveState {
  const { review } = state;
  if (!review || review.historical || sameChanges(previous, state.diffs)) return state;
  if (!scopedReview(activeToolOptions(state), writableCopy(state)))
    return { ...state, review: undefined };
  const { id, key, files } = review;
  return { ...state, review: { id, key, files, status: "stale" } };
}
