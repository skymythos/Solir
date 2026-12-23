import { useState, type KeyboardEvent } from "react";
import type { ReviewAnchor } from "@solir/stave";
import type { InlineDiffReviewNote } from "@solir/protocol";
import { ChevronDown, ChevronRight, Copy, MessageSquarePlus, Pencil, Trash2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import type { ReviewComments } from "./useReviewComments";
import { ToolButton, ToolItem, ToolMenu } from "./ToolChrome";
import { Button } from "../ui/button";

export function noteLocation(target: ReviewAnchor) {
  if (target.lineNumber === null) return target.filePath;
  let number = String(target.lineNumber);
  if (target.lineStart && target.lineStart !== target.lineNumber)
    number = target.lineStart + "–" + number;
  return target.filePath + ":" + number;
}

export function InlineDiffNoteComposer({
  comments,
  detached,
}: {
  comments: ReviewComments;
  detached?: boolean;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const comment = useSlice((s) => s.reviewDraft?.comment ?? "");
  const { target, cancel, save } = comments;
  if (!target) return null;
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return cancel();
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    save(comment);
  }
  return (
    <div
      data-testid="solir-diff-note-composer"
      className="mx-2 my-2 rounded-xl border border-border bg-card p-2 font-sans text-xs leading-5 text-foreground shadow-sm focus-within:border-ring/60"
    >
      <div className="flex min-w-0 items-center gap-1 px-1 text-[11px] text-muted-foreground">
        {target.side === "old" && <span className="shrink-0">{t("review.before")}</span>}
        <span className="truncate font-mono" title={noteLocation(target)}>
          {noteLocation(target)}
        </span>
      </div>
      {detached && (
        <div className="my-1 rounded bg-secondary/60 px-2 py-1">
          <p className="text-[11px] text-muted-foreground">{t("review.originalExcerpt")}</p>
          <pre className="solir-thin-scroll max-h-24 overflow-auto text-[11px]">
            {target.lineText}
          </pre>
        </div>
      )}
      <textarea
        ref={comments.focus}
        rows={2}
        aria-label={t("diff.notePlaceholder")}
        placeholder={t("diff.notePlaceholder")}
        value={comment}
        onChange={(event) => void dispatch({ kind: "review.compose", comment: event.target.value })}
        onKeyDown={keyDown}
        className="solir-thin-scroll block max-h-40 min-h-12 w-full resize-none bg-transparent px-1 py-1 text-[13px] outline-none [field-sizing:content] placeholder:text-muted-foreground"
      />
      <div className="mt-1 flex items-center justify-end gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={cancel}
          className="h-7 px-2.5 text-xs"
        >
          {t("review.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!comment.trim()}
          onClick={() => save(comment)}
          className="h-7 px-3 text-xs"
        >
          {target.noteId && t("files.save")}
          {!target.noteId && t("diff.saveNote")}
        </Button>
      </div>
    </div>
  );
}

export function ReviewComment({
  note,
  comments,
  summary,
}: {
  note: InlineDiffReviewNote;
  comments: ReviewComments;
  summary?: boolean;
}) {
  const { t } = useI18n();
  const [collapsed, collapse] = useState(false);
  const location = noteLocation(note);
  let testId = "solir-inline-note-" + note.id;
  if (summary) testId = "solir-diff-note-" + note.id;
  return (
    <div
      data-testid={testId}
      className="m-2 min-w-0 rounded-xl border border-border/80 bg-card px-2 py-1.5 font-sans text-xs leading-5 text-foreground"
    >
      <div className="flex items-center gap-1">
        <ToolButton
          className="size-5"
          label={t("diff.toggleFile", { path: location })}
          aria-expanded={!collapsed}
          onClick={() => collapse(!collapsed)}
        >
          {collapsed && <ChevronRight />}
          {!collapsed && <ChevronDown />}
        </ToolButton>
        <span className="shrink-0 font-medium">{t("review.author")}</span>
        {note.side === "old" && <span className="text-muted-foreground">{t("review.before")}</span>}
        <button
          type="button"
          title={location}
          className="min-w-0 flex-1 cursor-pointer truncate text-left font-mono text-[11px] text-muted-foreground"
          onClick={() => collapse(!collapsed)}
        >
          {location}
        </button>
        <ToolButton
          label={t("stream.editMessage")}
          className="size-6"
          disabled={comments.sending}
          onClick={() => comments.edit(note)}
        >
          <Pencil />
        </ToolButton>
        <CommentMenu note={note} comments={comments} />
      </div>
      {!collapsed && (
        <div className="px-1 pb-0.5">
          {summary && note.lineText && (
            <pre className="solir-thin-scroll my-1 max-h-16 overflow-auto rounded bg-secondary/60 px-2 py-0.5 text-[11px] text-muted-foreground">
              {note.lineText}
            </pre>
          )}
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.comment}</p>
        </div>
      )}
    </div>
  );
}

function CommentMenu({ note, comments }: { note: InlineDiffReviewNote; comments: ReviewComments }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const location = noteLocation(note);
  return (
    <ToolMenu label={t("review.commentActions")}>
      <ToolItem
        icon={<MessageSquarePlus />}
        run={() =>
          void dispatch({
            kind: "composer.setQuote",
            blockId: "review:" + note.id,
            role: "user",
            text: note.comment,
            sourceLabel: location,
          })
        }
      >
        {t("review.addChat")}
      </ToolItem>
      <ToolItem
        icon={<Copy />}
        run={() =>
          void dispatch({ kind: "ui.copyText", text: location, label: t("review.copyLine") })
        }
      >
        {t("review.copyLine")}
      </ToolItem>
      <ToolItem
        icon={<Trash2 />}
        disabled={comments.sending || comments.target?.noteId === note.id}
        run={() =>
          void dispatch({
            kind: "review.removeDiffNote",
            projectId: note.projectId,
            noteId: note.id,
          })
        }
      >
        {t("composer.queueRemove")}
      </ToolItem>
    </ToolMenu>
  );
}
