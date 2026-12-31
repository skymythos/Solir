import { localProjectMain } from "../types/threadPanel";
import { projectExecutionMode } from "../types/projectExecution";
import type { StaveState } from "./types";

function eligible(state: StaveState) {
  if (state.composerMode !== "coordinate" && state.composerMode !== "propose") return false;
  return !state.composerSending && !state.composerReview && !!localProjectMain(state);
}

function hasDraft(state: StaveState) {
  return Boolean(
    state.composerDraft ||
    state.composerQuote ||
    state.composerReferences.length ||
    state.composerAttachments.length ||
    state.composerMountedSkills.length ||
    state.composerMountedMcps.length
  );
}

function reconsider(prev: StaveState, next: StaveState) {
  if (prev.coordinationRequest !== next.coordinationRequest) return true;
  if (prev.sessionViewKey !== next.sessionViewKey || prev.composerMode !== next.composerMode)
    return true;
  if (prev.composerSending !== next.composerSending || prev.composerReview !== next.composerReview)
    return true;
  return next.composerMode === "propose" && !hasDraft(next) && hasDraft(prev);
}

function preserveDraft(prev: StaveState, next: StaveState) {
  const request = next.coordinationRequest;
  if (request?.action === "mode" && request !== prev.coordinationRequest) return false;
  return hasDraft(next);
}

export function reconcileProjectMode(prev: StaveState, next: StaveState): StaveState {
  if (!reconsider(prev, next) || !eligible(next)) return next;
  const request = next.coordinationRequest;
  if (request?.projectId !== next.activeProjectId || request.status === "pending") return next;
  const mode = projectExecutionMode(next) ?? "propose";
  if (mode === next.composerMode) return next;
  if (mode === "coordinate" && preserveDraft(prev, next)) return next;
  return { ...next, composerMode: mode };
}
