import { hasDraftContext } from "./draftStorage";
import { projectExecutionMode, projectModeSettled } from "../types/projectExecution";
import type { StaveState } from "./types";

function eligible(state: StaveState) {
  return !state.composerSending && !state.composerReview && projectModeSettled(state);
}

function reconsider(prev: StaveState, next: StaveState) {
  if (prev.coordinationRequest !== next.coordinationRequest) return true;
  if (prev.sessionViewKey !== next.sessionViewKey || prev.composerMode !== next.composerMode)
    return true;
  if (prev.composerSending !== next.composerSending || prev.composerReview !== next.composerReview)
    return true;
  return next.composerMode === "propose" && !hasDraftContext(next) && hasDraftContext(prev);
}

function preserveDraft(prev: StaveState, next: StaveState) {
  const request = next.coordinationRequest;
  if (request?.action === "mode" && request !== prev.coordinationRequest) return false;
  return hasDraftContext(next);
}

export function reconcileProjectMode(prev: StaveState, next: StaveState): StaveState {
  if (!reconsider(prev, next) || !eligible(next)) return next;
  const mode = projectExecutionMode(next) ?? "propose";
  if (next.composerMode === "workspace") {
    if (mode !== "propose") return next;
    return { ...next, composerMode: mode, workspaceSuggestions: true };
  }
  if (mode === next.composerMode) return next;
  if (mode === "propose") return { ...next, composerMode: mode };
  if (preserveDraft(prev, next)) return next;
  if (next.workspaceSuggestions)
    return { ...next, composerMode: "workspace", workspaceSuggestions: undefined };
  return { ...next, composerMode: mode };
}
