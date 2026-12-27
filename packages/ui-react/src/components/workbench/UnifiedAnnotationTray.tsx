import { reviewLimits } from "@solir/stave";
import { useState } from "react";
import { Loader2, Pencil, Send, Trash2, X } from "lucide-react";
import type { UnifiedAnnotationItem, UnifiedAnnotationSourceName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { ToolButton } from "../ui/ToolChrome";
import { focusNote, submitOnEnter } from "./FileNote";

const SOURCE_LABEL_KEYS: Readonly<Record<UnifiedAnnotationSourceName, MessageKey>> = {
  markdown: "annotate.sourceMarkdown",
  pdf: "annotate.sourcePdf",
  diff: "annotate.sourceDiff",
  browser: "annotate.sourceBrowser",
};

type Edit = { id: string; text: string };
interface NoteRowProps {
  item: UnifiedAnnotationItem;
  edit?: Edit;
  change: (edit?: Edit) => void;
  blocked: boolean;
}
function NoteRow({ item, edit, change, blocked }: NoteRowProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  let location = item.targetPath;
  if (item.location) location += ":" + item.location;
  function save() {
    if (!edit?.text.trim()) return;
    void dispatch({
      kind: "annotation.add",
      annotationId: item.id,
      targetPath: item.targetPath,
      source: item.source,
      location: item.location,
      excerpt: item.excerpt,
      comment: edit.text,
    });
    change();
  }
  return (
    <div
      data-testid={"solir-unified-annotation-" + item.id}
      className="flex items-center gap-1 px-3 py-1.5"
    >
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex gap-2 text-[11px] text-muted-foreground">
          <span className="shrink-0">{t(SOURCE_LABEL_KEYS[item.source])}</span>
          <code className="truncate" title={item.excerpt}>
            {location}
          </code>
        </div>
        {edit && (
          <form
            className="flex items-end gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <textarea
              value={edit.text}
              ref={focusNote}
              maxLength={reviewLimits.noteChars}
              aria-label={t("viewer.editNote")}
              onChange={(e) => change({ ...edit, text: e.target.value })}
              onKeyDown={(e) => submitOnEnter(e, () => change())}
              className="min-w-0 flex-1 resize-none rounded-lg border border-border p-1.5 outline-ring"
            />
            <ToolButton label={t("review.cancel")} onClick={() => change()}>
              <X />
            </ToolButton>
            <Button
              size="sm"
              disabled={!edit.text.trim()}
              className="h-7 px-2 text-xs"
              type="submit"
            >
              {t("files.save")}
            </Button>
          </form>
        )}
        {!edit && (
          <p className="m-0 line-clamp-3 break-words whitespace-pre-wrap" title={item.comment}>
            {item.comment}
          </p>
        )}
      </div>
      {!edit && (
        <>
          <ToolButton
            disabled={blocked}
            label={t("viewer.editNote")}
            onClick={() => change({ id: item.id, text: item.comment })}
          >
            <Pencil />
          </ToolButton>
          <ToolButton
            disabled={blocked}
            label={t("viewer.noteRemove")}
            onClick={() => void dispatch({ kind: "annotation.remove", annotationId: item.id })}
          >
            <X />
          </ToolButton>
        </>
      )}
    </div>
  );
}

function Tray({ annotations }: { annotations: readonly UnifiedAnnotationItem[] }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const session = useSlice((s) => s.activeSessionId);
  const sending = useSlice((s) => !!s.annotationDelivery);
  const [edit, change] = useState<Edit>();
  const [clear, ask] = useState(false);
  const blocked = !!edit || sending;
  return (
    <section
      data-testid="solir-unified-annotation-tray"
      className="flex max-h-[40%] min-h-0 shrink-0 flex-col border-t border-border text-xs"
    >
      <header className="flex shrink-0 items-center justify-between gap-1 px-3 py-1">
        {!clear && (
          <>
            <span className="min-w-0 flex-1 truncate font-medium">
              {t("annotate.trayTitle")} · {annotations.length}
            </span>
            <ToolButton
              label={t("annotate.clearAll")}
              data-testid="solir-unified-annotation-clear"
              disabled={blocked}
              onClick={() => ask(true)}
            >
              <Trash2 />
            </ToolButton>
            <Button
              size="sm"
              data-testid="solir-unified-annotation-deliver"
              disabled={!session || blocked}
              className="h-7 gap-1.5 rounded-lg px-2 text-xs"
              onClick={() => void dispatch({ kind: "annotation.deliverAll" })}
            >
              {sending && <Loader2 className="animate-spin" />}
              {!sending && <Send />}
              {t("annotate.deliverAll")}
            </Button>
          </>
        )}
        {clear && (
          <>
            <span className="me-auto">{t("review.clearConfirm")}</span>
            <Button variant="ghost" size="sm" onClick={() => ask(false)}>
              {t("review.cancel")}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => void dispatch({ kind: "annotation.clear" })}
            >
              {t("review.confirm")}
            </Button>
          </>
        )}
      </header>
      <div className="solir-thin-scroll min-h-0 divide-y divide-border overflow-y-auto">
        {annotations.map((item) => (
          <NoteRow
            key={item.id}
            item={item}
            edit={(edit?.id === item.id && edit) || undefined}
            change={change}
            blocked={blocked || clear}
          />
        ))}
      </div>
    </section>
  );
}

export function UnifiedAnnotationTray() {
  const annotations = useSlice((s) => s.unifiedAnnotations);
  const key = useSlice((s) => s.sessionViewKey);
  if (!annotations.length) return null;
  return <Tray key={key} annotations={annotations} />;
}
