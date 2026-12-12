import { useState, type KeyboardEvent } from "react";
import { MessageSquarePlus, MessageSquareText, Send, Trash2, X } from "lucide-react";
import type { UnifiedAnnotationItem, UnifiedAnnotationSourceName } from "@solir/protocol";
import { useI18n, type MessageKey } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge, type BadgeProps } from "../ui/badge";
import { Button } from "../ui/button";

const SOURCE_LABEL_KEYS: Readonly<Record<UnifiedAnnotationSourceName, MessageKey>> = {
  markdown: "annotate.sourceMarkdown",
  pdf: "annotate.sourcePdf",
  diff: "annotate.sourceDiff",
  browser: "annotate.sourceBrowser",
};

const SOURCE_BADGE_VARIANTS: Readonly<Record<UnifiedAnnotationSourceName, BadgeProps["variant"]>> =
  {
    markdown: "default",
    pdf: "warn",
    diff: "ok",
    browser: "secondary",
  };

function formatAnnotationTarget(item: UnifiedAnnotationItem): string {
  if (item.location) return `${item.targetPath}:${item.location}`;
  return item.targetPath;
}

function defaultAnnotationLocation(source: UnifiedAnnotationSourceName): string {
  if (source === "pdf") return "p.1";
  return "L1";
}

function defaultAnnotationExcerpt(content: string | null): string {
  if (!content) return "";
  const firstLine = content.split("\n").find((line) => line.trim().length > 0);
  if (!firstLine) return "";
  return firstLine.trim().slice(0, 120);
}

function readWindowSelection(): string {
  if (typeof window === "undefined") return "";
  return (window.getSelection()?.toString() ?? "").trim().slice(0, 200);
}

export interface InlineFileAnnotationBarProps {
  readonly source: UnifiedAnnotationSourceName;
  readonly targetPath: string;
  readonly content: string | null;
}

export function InlineFileAnnotationBar({
  source,
  targetPath,
  content,
}: InlineFileAnnotationBarProps) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [comment, setComment] = useState("");
  const trimmed = comment.trim();

  const submitAnnotation = () => {
    if (!trimmed) return;
    const selectedExcerpt = readWindowSelection() || defaultAnnotationExcerpt(content);
    void dispatch({
      kind: "annotation.add",
      source,
      targetPath,
      location: defaultAnnotationLocation(source),
      excerpt: selectedExcerpt,
      comment: trimmed,
    });
    setComment("");
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitAnnotation();
    }
  };

  return (
    <div
      data-testid="solir-file-annotation-bar"
      className="flex shrink-0 items-center gap-1.5 border-t border-border bg-secondary/35 px-2.5 py-1.5"
    >
      <Badge variant={SOURCE_BADGE_VARIANTS[source]} className="shrink-0">
        {t(SOURCE_LABEL_KEYS[source])}
      </Badge>
      <input
        type="text"
        value={comment}
        data-testid="solir-file-annotation-input"
        placeholder={t("annotate.placeholder")}
        aria-label={t("annotate.placeholder")}
        onChange={(event) => setComment(event.target.value)}
        onKeyDown={handleKeyDown}
        className="h-7 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring"
      />
      <Button
        type="button"
        size="sm"
        disabled={!trimmed}
        data-testid="solir-file-annotation-submit"
        onClick={submitAnnotation}
        className="h-7 shrink-0 gap-1 px-2.5 text-[11px]"
      >
        <MessageSquarePlus className="size-3" />
        <span>{t("annotate.addAction")}</span>
      </Button>
    </div>
  );
}

function UnifiedAnnotationRow({ item }: { readonly item: UnifiedAnnotationItem }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const excerpt = item.excerpt.trim();

  return (
    <div
      data-testid={`solir-unified-annotation-${item.id}`}
      className="flex items-start justify-between gap-2 rounded-lg border border-border/80 bg-background/80 px-2.5 py-2"
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={SOURCE_BADGE_VARIANTS[item.source]}>
            {t(SOURCE_LABEL_KEYS[item.source])}
          </Badge>
          <span className="min-w-0 truncate font-mono text-[11px] font-medium text-foreground">
            {formatAnnotationTarget(item)}
          </span>
        </div>
        {excerpt && (
          <div className="truncate rounded bg-secondary/60 px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground">
            {excerpt}
          </div>
        )}
        <p className="m-0 break-words text-xs text-foreground/90">{item.comment}</p>
      </div>
      <button
        type="button"
        data-testid={`solir-unified-annotation-remove-${item.id}`}
        aria-label={t("browser.annotationRemoveAria")}
        title={t("browser.annotationRemoveAria")}
        onClick={() => void dispatch({ kind: "annotation.remove", annotationId: item.id })}
        className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

export function UnifiedAnnotationTray() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const annotations = useSlice((s) => s.unifiedAnnotations);
  const activeSessionId = useSlice((s) => s.activeSessionId);

  if (annotations.length === 0) return null;

  return (
    <div
      data-testid="solir-unified-annotation-tray"
      className="flex shrink-0 flex-col gap-2 rounded-xl border border-border bg-card p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <MessageSquareText className="size-3.5 shrink-0 text-primary" />
          <span className="text-xs font-semibold text-foreground">{t("annotate.trayTitle")}</span>
          <Badge variant="secondary">{annotations.length}</Badge>
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="solir-unified-annotation-clear"
            onClick={() => void dispatch({ kind: "annotation.clear" })}
            className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
          >
            <Trash2 className="size-3" />
            <span>{t("annotate.clearAll")}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!activeSessionId.trim()}
            data-testid="solir-unified-annotation-deliver"
            onClick={() => void dispatch({ kind: "annotation.deliverAll" })}
            className="h-7 gap-1.5 px-2.5 text-[11px]"
          >
            <Send className="size-3" />
            <span>{t("annotate.deliverAll")}</span>
          </Button>
        </div>
      </div>

      <div className="solir-thin-scroll max-h-44 space-y-1.5 overflow-y-auto pr-0.5">
        {annotations.map((item) => (
          <UnifiedAnnotationRow key={item.id} item={item} />
        ))}
      </div>
    </div>
  );
}
