import { useState } from "react";
import { ArrowUp, Check, MessageSquarePlus, Trash2, X } from "lucide-react";
import type { BrowserAnnotationItem } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";

const icon =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-40";

function Note({ item, index }: { item: BrowserAnnotationItem; index: number }) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [text, setText] = useState(item.comment);
  const { x, y, width, height } = item.rect;
  const remove = () => void dispatch({ kind: "browser.removeAnnotation", id: item.id });
  const save = (comment: string) =>
    void dispatch({ kind: "browser.updateAnnotationComment", id: item.id, comment });
  const cancel = () => {
    if (item.comment) return save(item.comment);
    remove();
  };
  const commit = () => text.trim() && save(text.trim());
  const label = t("browser.annotationCommentPlaceholder");
  const { editor, position } = notePosition(item);
  return (
    <div
      className="absolute inset-0 isolate"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) cancel();
      }}
    >
      <div
        className="pointer-events-none absolute border-2 border-[#0285ff] bg-[#0285ff]/5"
        style={{ left: x, top: y, width, height }}
      />
      <dialog
        ref={editor}
        open
        aria-label={label}
        data-testid={`solir-browser-annotation-${index}`}
        className="absolute m-0 w-[min(312px,calc(100%_-_20px))] rounded-[18px] border border-border/70 bg-popover p-2 text-popover-foreground shadow-[0_6px_24px_#0002,0_1px_4px_#0001]"
        style={position}
      >
        <textarea
          ref={focusNote}
          aria-label={label}
          placeholder={label}
          value={text}
          rows={2}
          maxLength={4000}
          className="block h-[54px] w-full resize-none bg-transparent px-1.5 py-1 text-[13px] leading-5 text-foreground outline-none placeholder:text-muted-foreground"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            event.stopPropagation();
            if (event.key === "Escape") cancel();
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            commit();
          }}
        />
        <div className="flex items-center gap-1">
          <span className="mx-1 grid size-5 place-items-center rounded-full rounded-bl-sm bg-[#087cf0] text-[11px] font-semibold text-white">
            {index}
          </span>
          <span
            className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground"
            title={item.selector}
          >
            {noteTarget(item)}
          </span>
          {item.comment && (
            <button
              type="button"
              className={icon}
              aria-label={t("browser.annotationRemoveAria")}
              onClick={remove}
            >
              <Trash2 size={14} />
            </button>
          )}
          <button
            type="button"
            className={icon}
            aria-label={t("browser.annotationCancel")}
            onClick={cancel}
          >
            <X size={15} />
          </button>
          <button
            type="button"
            className="grid size-7 place-items-center rounded-full bg-foreground text-background transition-opacity disabled:opacity-30"
            aria-label={t("browser.annotationSave")}
            disabled={!text.trim()}
            onClick={commit}
          >
            <Check size={16} />
          </button>
        </div>
      </dialog>
    </div>
  );
}

function focusNote(node: HTMLTextAreaElement | null) {
  node?.focus({ preventScroll: true });
}

function noteTarget(item: BrowserAnnotationItem) {
  if (item.area) return item.rect.width + " × " + item.rect.height;
  return item.textExcerpt || item.tagName;
}

export function BrowserAnnotationEditor() {
  const active = useSlice((s) => s.browserAnnotationMode && s.activeBrowserTabId);
  const items = useSlice((s) => s.browserAnnotations);
  const idx = items.findIndex((item) => item.tabId === active && item.editing);
  const item = items[idx];
  if (!item) return null;
  return <Note key={item.id} item={item} index={idx + 1} />;
}

export function BrowserAnnotationTray() {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const items = useSlice((s) => s.browserAnnotations);
  const active = useSlice((s) => s.browserAnnotationMode);
  const editing = items.some((i) => i.editing);
  if (!active) return null;
  const send = t("browser.annotationSendBatch", { count: String(items.length) });
  return (
    <div
      data-testid="solir-browser-annotation-tray"
      role="toolbar"
      aria-label={t("browser.annotationTrayTitle")}
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#087cf0]/10 px-2.5 py-1 text-xs font-medium text-[#087cf0]">
        <MessageSquarePlus size={14} />
        {t("browser.annotationTrayTitle")}
        {items.length > 0 && " · " + items.length}
      </span>
      <span
        className="mx-1 flex-1 truncate text-[11px] text-muted-foreground"
        title={t("browser.annotationPickerActiveHint")}
      >
        {t("browser.annotationPickerActiveHint")}
      </span>
      {items.length > 0 && (
        <button
          type="button"
          disabled={editing}
          title={send}
          aria-label={send}
          onClick={() => void dispatch({ kind: "browser.submitAnnotationsBatch" })}
          className="grid size-7 shrink-0 place-items-center rounded-full bg-foreground text-background disabled:opacity-30"
        >
          <ArrowUp size={16} />
        </button>
      )}
      <button
        type="button"
        className={icon}
        aria-label={t("browser.annotationExit")}
        title={t("browser.annotationExit")}
        onClick={() => void dispatch({ kind: "browser.setAnnotationMode", enabled: false })}
      >
        <X size={16} />
      </button>
    </div>
  );
}

function notePosition(item: BrowserAnnotationItem) {
  const { x, y, width, height } = item.rect;
  const editor = (node: HTMLDialogElement | null) => {
    const parent = node?.parentElement;
    if (!node || !parent) return;
    const update = () => {
      const bottom = y + height + 10;
      const max = parent.clientHeight - node.offsetHeight - 8;
      let next = bottom;
      if (bottom > max && y > node.offsetHeight + 18) next = y - node.offsetHeight - 10;
      node.style.top = Math.max(8, Math.min(next, max)) + "px";
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(parent);
    return () => observer.disconnect();
  };
  return { editor, position: { left: `clamp(10px,${x + width / 2 - 156}px,100% - 322px)` } };
}
