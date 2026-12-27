import { useState } from "react";
import { ChevronDown, MessageSquareText, Send, Trash2, Loader2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ToolButton } from "../ui/ToolChrome";
import { InlineDiffNoteComposer, ReviewComment } from "./ReviewComment";
import type { Review } from "./useReview";

function NoteActions({ m, projectId }: { m: Review; projectId: string }) {
  const { t } = useI18n();
  const { comments, dispatch } = m;
  const { sending, target } = comments;
  const sessionId = useSlice(
    (s) => s.activeSessionId || s.projects.find((p) => p.id === projectId)?.mainSessionId
  );
  const [confirm, ask] = useState(false);
  if (confirm)
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
        <span className="px-1 text-xs">{t("review.clearConfirm")}</span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-7 text-xs"
          onClick={() => ask(false)}
        >
          {t("review.cancel")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          className="h-7 text-xs"
          disabled={sending || !!target?.noteId}
          onClick={() => void dispatch({ kind: "review.clearDiffNotes", projectId })}
        >
          {t("review.confirm")}
        </Button>
      </div>
    );
  return (
    <div className="flex items-center gap-1">
      <ToolButton
        disabled={sending || !!target?.noteId}
        label={t("diff.clearNotes")}
        onClick={() => ask(true)}
      >
        <Trash2 />
      </ToolButton>
      <Button
        type="button"
        size="sm"
        disabled={!sessionId || sending || !!target}
        className="h-7 gap-1.5 rounded-lg px-2.5 text-xs"
        onClick={() => {
          if (sessionId) void dispatch({ kind: "review.deliverNotes", projectId, sessionId });
        }}
      >
        {sending && <Loader2 className="size-3.5 animate-spin" />}
        {!sending && <Send className="size-3.5" />}
        {t("diff.deliverNotes")}
      </Button>
    </div>
  );
}

export function DiffReviewNoteTray({ m }: { m: Review }) {
  const { t } = useI18n();
  const { projectId, comments } = m;
  const { queued, target } = comments;
  const [expanded, expand] = useState(false);
  const outside = target && !m.visible.some((file) => file.path === target.filePath);
  if (!projectId || (!queued.length && !outside)) return null;
  return (
    <div
      data-testid="solir-diff-review-note-tray"
      className="solir-thin-scroll max-h-[45%] shrink-0 overflow-y-auto border-b border-border"
    >
      {outside && <InlineDiffNoteComposer comments={comments} detached />}
      {!!queued.length && (
        <div className="flex flex-wrap items-center justify-between gap-1 px-2 py-1">
          <button
            type="button"
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs font-medium hover:bg-secondary"
            onClick={() => expand(!expanded)}
            aria-expanded={expanded}
          >
            <MessageSquareText className="size-3.5 text-muted-foreground" />
            {t("diff.reviewNotesTitle")}
            <span className="text-muted-foreground tabular-nums">{queued.length}</span>
            <ChevronDown
              className="size-3.5 text-muted-foreground aria-expanded:rotate-180"
              aria-expanded={expanded}
            />
          </button>
          <NoteActions m={m} projectId={projectId} />
        </div>
      )}
      {expanded &&
        queued.map((note) => (
          <ReviewComment key={note.id} note={note} comments={comments} summary />
        ))}
    </div>
  );
}
