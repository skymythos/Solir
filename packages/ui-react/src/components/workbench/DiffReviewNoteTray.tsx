import { useCallback, useState, type KeyboardEvent } from "react";
import { MessageSquareText, Plus, Send, Trash2, X } from "lucide-react";
import type { InlineDiffReviewNote, WorkspaceProject } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const EMPTY_NOTES: readonly InlineDiffReviewNote[] = [];

function noteButtonClass(active: boolean): string {
  if (active) {
    return "inline-flex size-4 cursor-pointer items-center justify-center rounded bg-primary/15 text-primary opacity-100";
  }
  return "inline-flex size-4 cursor-pointer items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-primary/15 hover:text-primary focus-visible:opacity-100 group-hover:opacity-100";
}

export function DiffNoteTrigger({
  active,
  onClick,
}: {
  readonly active: boolean;
  readonly onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-label={t("diff.addNoteAria")}
      title={t("diff.addNoteAria")}
      onClick={onClick}
      className={noteButtonClass(active)}
    >
      <Plus className="size-3" />
    </button>
  );
}

function selectProjectNotes(
  notesByProjectId: Readonly<Record<string, readonly InlineDiffReviewNote[]>>,
  projectId: string | null
): readonly InlineDiffReviewNote[] {
  if (!projectId) return EMPTY_NOTES;
  return notesByProjectId[projectId] ?? EMPTY_NOTES;
}

function resolveTargetSessionId(
  activeSessionId: string,
  activeProjectId: string | null,
  projects: readonly WorkspaceProject[]
): string {
  if (activeSessionId.trim()) return activeSessionId;
  if (!activeProjectId) return "";
  const matched = projects.find((project) => project.id === activeProjectId);
  return matched?.mainSessionId ?? "";
}

function formatNoteLocation(note: InlineDiffReviewNote): string {
  if (note.lineNumber === null) return note.filePath;
  return `${note.filePath}:${note.lineNumber}`;
}

export interface InlineDiffNoteComposerProps {
  readonly projectId: string;
  readonly filePath: string;
  readonly lineNumber: number | null;
  readonly lineText: string;
  readonly onClose: () => void;
}

export function InlineDiffNoteComposer({
  projectId,
  filePath,
  lineNumber,
  lineText,
  onClose,
}: InlineDiffNoteComposerProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [comment, setComment] = useState("");
  const trimmed = comment.trim();
  const focusInputRef = useCallback((el: HTMLInputElement | null) => {
    el?.focus();
  }, []);

  const handleSave = () => {
    if (!trimmed) return;
    void dispatch({
      kind: "review.addDiffNote",
      projectId,
      filePath,
      lineNumber,
      lineText,
      comment: trimmed,
    });
    setComment("");
    onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSave();
    }
  };

  return (
    <div
      data-testid="solir-diff-note-composer"
      className="sticky left-0 flex items-center gap-1.5 border-y border-border/80 bg-card px-2.5 py-2 font-sans"
    >
      <input
        ref={focusInputRef}
        type="text"
        value={comment}
        placeholder={t("diff.notePlaceholder")}
        aria-label={t("diff.notePlaceholder")}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={handleKeyDown}
        className="h-7 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <Button
        type="button"
        size="sm"
        disabled={!trimmed}
        onClick={handleSave}
        className="h-7 shrink-0 px-2.5 text-[11px]"
      >
        {t("diff.saveNote")}
      </Button>
      <button
        type="button"
        aria-label={t("common.close")}
        onClick={onClose}
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

function DiffReviewNoteRow({
  note,
  projectId,
}: {
  readonly note: InlineDiffReviewNote;
  readonly projectId: string;
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const excerpt = note.lineText.trim();

  return (
    <div
      data-testid={`solir-diff-note-${note.id}`}
      className="flex items-start justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="truncate font-mono text-[11px] font-medium text-foreground">
          {formatNoteLocation(note)}
        </div>
        {excerpt && (
          <div className="truncate rounded bg-secondary/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
            {excerpt}
          </div>
        )}
        <p className="m-0 break-words text-xs text-foreground/90">{note.comment}</p>
      </div>
      <button
        type="button"
        aria-label={t("composer.queueRemove")}
        onClick={() =>
          void dispatch({
            kind: "review.removeDiffNote",
            projectId,
            noteId: note.id,
          })
        }
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

export function DiffReviewNoteTray() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const notes = useSlice((s) => selectProjectNotes(s.reviewNotesByProjectId, s.activeProjectId));
  const targetSessionId = useSlice((s) =>
    resolveTargetSessionId(s.activeSessionId, s.activeProjectId, s.projects)
  );

  if (!activeProjectId || notes.length === 0) return null;

  return (
    <div
      data-testid="solir-diff-review-note-tray"
      className="flex shrink-0 flex-col gap-2 rounded-xl border border-border bg-card p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MessageSquareText className="size-3.5 shrink-0 text-primary" />
          <span className="text-xs font-semibold text-foreground">
            {t("diff.reviewNotesTitle")}
          </span>
          <Badge variant="secondary">{notes.length}</Badge>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              void dispatch({ kind: "review.clearDiffNotes", projectId: activeProjectId })
            }
            className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
          >
            <Trash2 className="size-3" />
            <span>{t("diff.clearNotes")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!targetSessionId}
            onClick={() =>
              void dispatch({
                kind: "review.deliverNotes",
                projectId: activeProjectId,
                sessionId: targetSessionId,
              })
            }
            className="h-7 gap-1.5 px-2.5 text-[11px]"
          >
            <Send className="size-3" />
            <span>{t("diff.deliverNotes")}</span>
          </Button>
        </div>
      </div>

      <div className="solir-thin-scroll max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
        {notes.map((note) => (
          <DiffReviewNoteRow key={note.id} note={note} projectId={activeProjectId} />
        ))}
      </div>
    </div>
  );
}
