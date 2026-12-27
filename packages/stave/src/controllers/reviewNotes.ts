import type { InlineDiffReviewNote } from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { updateSessionView } from "../state/sessionView";
import type { StaveStoreApi } from "../state/types";

export function saveReviewNote(
  store: StaveStoreApi,
  input: ParsedIntentByKind<"review.addDiffNote">
) {
  const { projectId, noteId, comment, filePath, lineStart, lineNumber, side, lineText } = input;
  store.setState((s) => {
    const entries = s.reviewNotesByProjectId[projectId] ?? [];
    if (noteId) {
      const updated = entries.map((note) => {
        if (note.id !== noteId || note.filePath !== filePath) return note;
        return { ...note, comment };
      });
      return { reviewNotesByProjectId: { ...s.reviewNotesByProjectId, [projectId]: updated } };
    }
    const note: InlineDiffReviewNote = {
      id: globalThis.crypto.randomUUID(),
      projectId,
      filePath,
      comment,
      lineStart,
      lineNumber,
      side,
      lineText,
      createdAt: new Date().toISOString(),
    };
    return {
      reviewNotesByProjectId: { ...s.reviewNotesByProjectId, [projectId]: [...entries, note] },
    };
  });
}

export type ReviewBatch = {
  readonly intent: ParsedIntentByKind<"review.deliverNotes">;
  readonly formattedPrompt: string;
  readonly notes: readonly InlineDiffReviewNote[];
  readonly viewKey: string;
  readonly idempotencyKey: string;
};

export function acknowledgeNotes(store: StaveStoreApi, batch: ReviewBatch) {
  const { projectId } = batch.intent;
  updateSessionView(store, batch.viewKey, (view) => {
    if (view.reviewDelivery !== batch.idempotencyKey) return;
    const current = view.reviewNotesByProjectId[projectId] ?? [];
    const sent = new Set(batch.notes);
    return {
      reviewNotesByProjectId: {
        ...view.reviewNotesByProjectId,
        [projectId]: current.filter((entry) => !sent.has(entry)),
      },
    };
  });
}

export async function deliverReviewBatch(
  store: StaveStoreApi,
  batch: ReviewBatch,
  send: () => Promise<void>
) {
  const state = store.getState();
  if (state.reviewDelivery || batch.viewKey !== state.sessionViewKey) return;
  if (state.activeSessionId && state.activeSessionId !== batch.intent.sessionId) return;
  if (state.activeProjectId && state.activeProjectId !== batch.intent.projectId) return;
  store.setState({ reviewDelivery: batch.idempotencyKey });
  try {
    await send();
  } finally {
    updateSessionView(store, batch.viewKey, (view) => {
      if (view.reviewDelivery !== batch.idempotencyKey) return;
      return { reviewDelivery: undefined };
    });
  }
}
