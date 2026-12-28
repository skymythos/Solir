import type { StreamBlock } from "@solir/protocol";
import { isLocalSession } from "../types/threadPanel";
import type { HistoryAction } from "./historyAction";
import type { StaveState } from "./types";

export type { HistoryAction } from "./historyAction";

export function historySource(state: Pick<StaveState, "sessions">, sid: string) {
  const session = state.sessions.find((s) => s.id === sid);
  if (session?.revision && isLocalSession(session)) return session;
}

export function hasUnsavedEdit(state: Pick<StaveState, "blocksById">, item?: HistoryAction) {
  return item?.mode === "edit" && state.blocksById[item.blockId]?.content !== item.text;
}

export function submissionTarget(state: StaveState, item: HistoryAction) {
  const sid = item.sessionId;
  if (item.mode === "fork" || item.error === "changed" || !item.text.trim()) return;
  if (state.composerSending || state.composerReview || state.streamingBySession[sid]) return;
  if (state.pendingReceipts[sid] || state.queuedBySession[sid]?.length) return;
  return historySource(state, sid);
}

export function editablePrompt(target: StreamBlock | undefined) {
  return target?.role === "user" && target.meta?.eventSeq && !target.id.startsWith("blk-steer-");
}

export function matchesPrompt(state: Pick<StaveState, "blocksById">, item: HistoryAction) {
  const prompt = state.blocksById[item.blockId];
  return (
    prompt?.sessionId === item.sessionId &&
    editablePrompt(prompt) &&
    prompt.meta?.eventSeq === item.eventSeq
  );
}

export function previousPromptId(
  state: Pick<StaveState, "blocksById" | "blockIdsBySession">,
  sid: string,
  answer?: StreamBlock
) {
  const turn = answer?.meta?.turnId;
  const ids = state.blockIdsBySession[sid] ?? [];
  const index = answer && ids.indexOf(answer.id);
  if (index === -1) return;
  return ids.slice(0, index).findLast((id) => {
    const block = state.blocksById[id];
    return editablePrompt(block) && (!turn || block?.meta?.turnId === turn);
  });
}
