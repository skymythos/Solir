import { Check, Trash2, X, SlidersHorizontal, GripHorizontal, MessageSquare } from "lucide-react";
import { browserLimits, type BrowserAnnotationItem } from "@solir/stave";
import { useI18n } from "../../../i18n";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { useBrowserStyle, type Adjustment } from "./useBrowserStyle";
import { BrowserStyleControls } from "./BrowserStyleControls";
import { useNotePosition } from "./annotationPosition";
import { ToolButton } from "../../ui/ToolChrome";
import { cn } from "../../../lib/utils";

function useNote(item: BrowserAnnotationItem, style: Adjustment) {
  const dispatch = useDispatch();
  const text = item.draft ?? item.comment;
  const saved = Boolean(item.comment || Object.keys(item.style ?? {}).length);
  const setText = (comment: string) =>
    void dispatch({ kind: "browser.updateAnnotationComment", id: item.id, comment, draft: true });
  const remove = () => void dispatch({ kind: "browser.removeAnnotation", id: item.id });
  const save = (comment: string, cancel = false) =>
    void dispatch({ kind: "browser.updateAnnotationComment", id: item.id, comment, cancel });
  const cancel = () => {
    if (saved) return save(item.comment, true);
    remove();
  };
  const ready = Boolean(text.trim() || style.count);
  const commit = () => ready && save(text.trim());
  return { text, saved, ready, setText, cancel, commit, remove };
}

interface NoteProps {
  item: BrowserAnnotationItem;
  index: number;
  scale: number;
}

function focusNote(node: HTMLTextAreaElement | null) {
  node?.focus({ preventScroll: true });
}

function noteTarget(item: BrowserAnnotationItem) {
  if (item.area) return item.rect.width + " × " + item.rect.height;
  return item.textExcerpt || item.tagName;
}

function Actions({
  model,
  note,
  item,
  index,
}: {
  model: Adjustment;
  note: ReturnType<typeof useNote>;
  item: BrowserAnnotationItem;
  index: number;
}) {
  const { t } = useI18n();
  let label = t("adjust.open");
  let confirm = t("browser.annotationSave");
  if (model.adjusting) label = t("adjust.note");
  if (model.count && !note.saved) confirm = t("adjust.add");
  let detail = noteTarget(item);
  if (model.count) detail = model.label;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <span className="mx-1 grid size-5 shrink-0 place-items-center rounded-full rounded-bl-sm bg-[#087cf0] text-[11px] font-semibold text-white">
        {index}
      </span>
      <span
        className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground"
        title={item.selector}
      >
        {detail}
      </span>
      {model.available && (
        <ToolButton
          label={label}
          title={t("adjust.hint")}
          onClick={() => model.show(!model.adjusting)}
          className="w-auto gap-1 rounded-full px-2 text-xs [&_svg]:size-3.5"
        >
          {model.adjusting && <MessageSquare />}
          {!model.adjusting && <SlidersHorizontal />}
          {label}
        </ToolButton>
      )}
      {note.saved && (
        <ToolButton
          label={t("browser.annotationRemoveAria")}
          onClick={note.remove}
          className="rounded-full"
        >
          <Trash2 />
        </ToolButton>
      )}
      <ToolButton
        label={t("browser.annotationCancel")}
        onClick={note.cancel}
        className="rounded-full"
      >
        <X />
      </ToolButton>
      <ToolButton
        label={confirm}
        onClick={note.commit}
        disabled={!note.ready}
        className="rounded-full bg-foreground text-background hover:bg-foreground/80 hover:text-background"
      >
        <Check />
      </ToolButton>
    </div>
  );
}

function Note({ item, index, scale }: NoteProps) {
  const { t } = useI18n();
  const model = useBrowserStyle(item);
  const note = useNote(item, model);
  const { rect, editor, handle } = useNotePosition(item, scale);
  let label = t("browser.annotationCommentPlaceholder");
  if (model.adjusting) label = t("adjust.description");
  return (
    <div
      className="absolute inset-0 z-10 isolate"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) note.cancel();
      }}
    >
      <div
        className="pointer-events-none absolute border-2 border-[#0285ff] bg-[#0285ff]/5"
        style={rect}
      />
      <dialog
        ref={editor}
        open
        aria-label={label}
        data-testid={`solir-browser-annotation-${index}`}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          e.stopPropagation();
          if (e.key === "Escape") note.cancel();
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") note.commit();
        }}
        className="absolute m-0 flex max-h-[min(556px,calc(100%_-_16px))] w-[min(312px,calc(100%_-_20px))] flex-col rounded-[22px] border border-border/70 bg-popover p-2 text-popover-foreground shadow-[0_6px_24px_#0002,0_1px_4px_#0001]"
      >
        {model.adjusting && (
          <>
            <div className="mb-2 flex shrink-0 items-center gap-2 px-1.5 text-xs">
              <span
                className="min-w-0 max-w-24 truncate font-mono text-muted-foreground"
                title={item.selector}
              >
                {"<" + item.tagName + ">"}
              </span>
              <ToolButton
                {...handle}
                label={t("adjust.move")}
                className="h-5 flex-1 cursor-grab touch-none active:cursor-grabbing"
              >
                <GripHorizontal />
              </ToolButton>
            </div>
            <BrowserStyleControls model={model} />
          </>
        )}
        <textarea
          ref={focusNote}
          aria-label={label}
          placeholder={label}
          value={note.text}
          rows={2}
          maxLength={browserLimits.annotationChars}
          className={cn(
            "block h-[54px] w-full shrink-0 resize-none bg-transparent px-1.5 py-1 text-[13px] leading-5 text-foreground outline-none placeholder:text-muted-foreground",
            model.adjusting && "my-1.5 h-11 border-t border-border pt-2"
          )}
          onChange={(event) => note.setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            event.stopPropagation();
            note.commit();
          }}
        />
        <Actions item={item} model={model} index={index} note={note} />
      </dialog>
    </div>
  );
}

export function BrowserAnnotationEditor({ scale = 1 }: { scale?: number }) {
  const active = useSlice((s) => s.browserAnnotationMode && s.activeBrowserTabId);
  const items = useSlice((s) => s.browserAnnotations);
  const idx = items.findIndex((item) => item.tabId === active && item.editing);
  const item = items[idx];
  if (!item) return null;
  return <Note key={item.id} item={item} index={idx + 1} scale={scale} />;
}
