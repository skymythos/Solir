import { useCallback, useMemo, useRef } from "react";
import type { ReviewAnchor } from "@solir/stave";
import type { InlineDiffReviewNote } from "@solir/protocol";
import { useDispatch, useSlice, useStaveGraph } from "../../primitives/StaveContext";

const EMPTY: readonly InlineDiffReviewNote[] = [];

export function useReviewComments() {
  const graph = useStaveGraph();
  const dispatch = useDispatch();
  const projectId = useSlice((s) => s.activeProjectId);
  const target = useSlice((s) => s.reviewDraft?.target);
  const queued = useSlice((s) => (projectId && s.reviewNotesByProjectId[projectId]) || EMPTY);
  const sending = useSlice((s) => Boolean(s.reviewDelivery));
  const input = useRef<HTMLTextAreaElement | null>(null);
  const focus = useCallback((el: HTMLTextAreaElement | null) => {
    input.current = el;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const byFile = useMemo(() => {
    const index = new Map<string, InlineDiffReviewNote[]>();
    for (const note of queued) {
      const group = index.get(note.filePath) ?? [];
      group.push(note);
      index.set(note.filePath, group);
    }
    return index;
  }, [queued]);

  function begin(next: ReviewAnchor, comment = "", extend = false) {
    const current = graph.getState().reviewDraft;
    if (current && (current.target.noteId || (current.comment && !extend)))
      return input.current?.focus();
    if (current && extend) comment = current.comment;
    void dispatch({ kind: "review.compose", target: next, comment });
  }
  function cancel() {
    void dispatch({ kind: "review.compose", target: null, comment: "" });
  }
  function edit(note: InlineDiffReviewNote) {
    if (sending) return;
    const { filePath, lineNumber, lineStart, lineText, side, id: noteId, comment } = note;
    begin({ filePath, lineNumber, lineStart, lineText, side, noteId }, comment);
  }
  function save(comment: string) {
    if (!comment.trim() || !target || !projectId) return;
    void dispatch({ kind: "review.addDiffNote", projectId, ...target, comment });
    cancel();
  }
  return { target, byFile, queued, begin, edit, save, cancel, focus, sending };
}
export type ReviewComments = ReturnType<typeof useReviewComments>;
