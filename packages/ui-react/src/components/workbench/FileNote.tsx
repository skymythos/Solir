import { reviewLimits } from "@solir/stave";
import { useCallback, type KeyboardEvent } from "react";
import { MessageSquarePlus, X } from "lucide-react";
import type { UnifiedAnnotationSourceName } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { Button } from "../ui/button";
import { ToolButton } from "../ui/ToolChrome";
import type { FileViewer } from "./useFileViewer";

type Note = NonNullable<FileViewer["comment"]>;

function locationOf(source: UnifiedAnnotationSourceName, note: Note) {
  if (source === "pdf" && note.page) return "p." + note.page;
  if (!note.line) return "";
  if (!note.endLine || note.endLine === note.line) return "L" + note.line;
  return "L" + note.line + "-L" + note.endLine;
}

function NoteLocation({ source, note }: { source: UnifiedAnnotationSourceName; note: Note }) {
  const { t } = useI18n();
  if (source === "pdf" && note.page) return t("viewer.commentPage", { page: note.page });
  if (note.line && note.endLine && note.line !== note.endLine)
    return t("viewer.lines", { from: note.line, to: note.endLine });
  if (note.line) return t("viewer.commentLine", { line: note.line });
  return t("viewer.fileComment");
}

export function focusNote(node: HTMLTextAreaElement | null) {
  if (!node) return;
  node.focus();
  node.setSelectionRange(node.value.length, node.value.length);
}
export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>, close: () => void) {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    return close();
  }
  if (event.key !== "Enter" || event.shiftKey) return;
  event.preventDefault();
  event.currentTarget.form?.requestSubmit();
}

export function InlineFileAnnotationBar({ m, selection }: { m: FileViewer; selection: Note }) {
  const { t } = useI18n();
  const { source, path, toggleComment } = m;
  const { comment, text } = selection;
  const { noteInputRef } = m;
  const attach = useCallback(
    (node: HTMLTextAreaElement | null) => {
      noteInputRef.current = node;
      focusNote(node);
    },
    [noteInputRef]
  );
  function submit() {
    if (!comment.trim()) return;
    void m.dispatch({
      kind: "annotation.add",
      source,
      targetPath: path,
      location: locationOf(source, selection),
      excerpt: text,
      comment,
    });
    toggleComment();
  }
  return (
    <form
      data-testid="solir-file-annotation-bar"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="mx-3 mb-3 flex shrink-0 flex-col gap-1 rounded-xl border border-border bg-popover p-2 shadow-sm focus-within:border-ring"
    >
      <div className="flex items-center gap-2 ps-1 text-xs text-muted-foreground">
        <span className="shrink-0 font-medium text-foreground">
          <NoteLocation source={source} note={selection} />
        </span>
        <code className="min-w-0 flex-1 truncate text-[11px]">{text}</code>
        <ToolButton label={t("review.cancel")} onClick={toggleComment}>
          <X />
        </ToolButton>
      </div>
      <div className="flex items-end gap-1">
        <textarea
          value={comment}
          rows={1}
          maxLength={reviewLimits.noteChars}
          data-testid="solir-file-annotation-input"
          ref={attach}
          placeholder={t("annotate.placeholder")}
          aria-label={t("annotate.placeholder")}
          onChange={(e) => m.adjust({ fileNote: { ...selection, comment: e.target.value } })}
          onKeyDown={(e) => submitOnEnter(e, toggleComment)}
          className="max-h-28 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[13px] outline-none [field-sizing:content] placeholder:text-muted-foreground"
        />
        <Button
          size="sm"
          type="submit"
          disabled={!comment.trim()}
          data-testid="solir-file-annotation-submit"
          className="h-7 shrink-0 gap-1 rounded-lg px-2 text-xs"
        >
          <MessageSquarePlus className="size-3.5" />
          {t("annotate.addAction")}
        </Button>
      </div>
    </form>
  );
}
