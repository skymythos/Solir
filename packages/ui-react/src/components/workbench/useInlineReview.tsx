import { useMemo, useRef, useState, type PointerEvent } from "react";
import { Plus } from "lucide-react";
import type { InlineDiffReviewNote } from "@solir/protocol";
import type { ParsedDiffLine } from "../../primitives/diffPatch";
import { indexReviewLines, type ReviewRange } from "../../primitives/reviewRange";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { InlineDiffNoteComposer, ReviewComment } from "./ReviewComment";
import type { ReviewComments } from "./useReviewComments";

type ButtonPointer = PointerEvent<HTMLButtonElement>;
function lineAt(e: ButtonPointer) {
  const element = e.currentTarget.ownerDocument.elementFromPoint(e.clientX, e.clientY);
  const cell = element?.closest<HTMLElement>("[data-review-id]");
  if (cell?.closest("[data-diff-view-mode]") !== e.currentTarget.closest("[data-diff-view-mode]"))
    return;
  return cell?.dataset.reviewId;
}

function groupComments(
  index: ReturnType<typeof indexReviewLines>,
  notes?: readonly InlineDiffReviewNote[]
) {
  const byLine = new Map<string, InlineDiffReviewNote[]>();
  for (const note of notes ?? []) {
    const range = index.locate(note);
    if (!range) continue;
    const group = byLine.get(range.last) ?? [];
    group.push(note);
    byLine.set(range.last, group);
  }
  return byLine;
}

function useRangeGesture(path: string, lines: readonly ParsedDiffLine[], comments: ReviewComments) {
  const index = useMemo(() => indexReviewLines(path, lines), [path, lines]);
  const draft = useMemo(() => index.locate(comments.target), [index, comments.target]);
  const [drag, preview] = useState<ReviewRange>();
  const pointer = useRef<number | null>(null);
  function cancel(button: HTMLButtonElement) {
    const id = pointer.current;
    if (id === null) return;
    if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
    pointer.current = null;
    preview(undefined);
  }
  function choose(id: string, extend = false) {
    if (extend && draft) return index.between(draft.first, id, draft.target.side);
    return index.between(id);
  }
  function begin(e: ButtonPointer, line: ParsedDiffLine) {
    if (!e.isPrimary || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    pointer.current = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    preview(choose(line.id, e.shiftKey));
  }
  function move(e: ButtonPointer, from: string) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const to = lineAt(e);
    if (!to) return preview(undefined);
    if (e.shiftKey && draft) return preview(choose(to, true));
    preview(index.between(from, to));
  }
  function commit(range: ReviewRange | undefined, extend = false) {
    preview(undefined);
    if (range) comments.begin(range.target, "", extend && !!draft);
  }
  function open(id: string, extend = false) {
    commit(choose(id, extend), extend);
  }
  return { index, draft, drag, cancel, begin, move, commit, open };
}

export function useInlineReview(
  path: string,
  lines: readonly ParsedDiffLine[],
  comments: ReviewComments
) {
  const { t } = useI18n();
  const { index, draft, drag, cancel, begin, move, commit, open } = useRangeGesture(
    path,
    lines,
    comments
  );
  const notes = comments.byFile.get(path);
  const byLine = useMemo(() => groupComments(index, notes), [index, notes]);
  const selected = drag ?? draft;
  function trigger(line: ParsedDiffLine) {
    return (
      <button
        type="button"
        aria-label={t("diff.addNoteAria")}
        title={t("review.selectRange")}
        onClick={(e) => {
          if (!e.detail) open(line.id, e.shiftKey);
        }}
        onPointerDown={(e) => begin(e, line)}
        onPointerMove={(e) => move(e, line.id)}
        onPointerUp={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) commit(drag, e.shiftKey);
        }}
        onPointerCancel={(e) => cancel(e.currentTarget)}
        onLostPointerCapture={(e) => cancel(e.currentTarget)}
        onKeyDown={(e) => {
          if (e.key === "Escape") cancel(e.currentTarget);
        }}
        className={cn(
          "mt-px inline-flex size-[18px] shrink-0 cursor-pointer touch-none items-center justify-center rounded-[5px] bg-primary text-primary-foreground opacity-0 shadow-xs hover:brightness-110 group-hover:opacity-100 focus-visible:opacity-100",
          selected?.last === line.id && "opacity-100"
        )}
      >
        <Plus className="size-3.5" />
      </button>
    );
  }

  function after(line: ParsedDiffLine) {
    const group = byLine.get(line.id);
    const editing = draft?.last === line.id;
    if (!group && !editing) return null;
    return (
      <>
        {group
          ?.filter((note) => note.id !== comments.target?.noteId)
          .map((note) => (
            <ReviewComment key={note.id} comments={comments} note={note} />
          ))}
        {editing && <InlineDiffNoteComposer comments={comments} />}
      </>
    );
  }
  return { trigger, after, open, draft, selectedLines: selected?.ids };
}
