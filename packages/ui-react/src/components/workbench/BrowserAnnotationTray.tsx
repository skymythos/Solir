import { Crosshair, Send, Trash2, X } from "lucide-react";
import type { BrowserAnnotationItem } from "@solir/stave";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

function AnnotationRow({ item, index }: { item: BrowserAnnotationItem; index: number }) {
  const dispatch = useDispatch();
  const { t } = useI18n();

  return (
    <div
      data-testid={`solir-browser-annotation-${index + 1}`}
      className="flex items-start gap-2 rounded-xl border border-border bg-background/85 p-2"
    >
      <span className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground font-mono text-[10px] font-bold text-background">
        {index + 1}
      </span>

      {item.thumbnailDataUrl && (
        <img
          src={item.thumbnailDataUrl}
          alt={item.selector}
          className="h-9 w-12 shrink-0 rounded-md border border-border object-cover"
        />
      )}

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-mono text-[11px] font-medium text-foreground">
            {item.selector}
          </span>
          {item.textExcerpt && (
            <span className="truncate text-[10.5px] text-muted-foreground">{item.textExcerpt}</span>
          )}
        </div>
        <input
          type="text"
          value={item.comment}
          placeholder={t("browser.annotationCommentPlaceholder")}
          onChange={(e) =>
            void dispatch({
              kind: "browser.updateAnnotationComment",
              id: item.id,
              comment: e.target.value,
            })
          }
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void dispatch({ kind: "browser.submitAnnotationsBatch" });
            }
          }}
          className="h-7 w-full rounded-lg border border-input bg-card px-2 text-[11.5px] text-foreground outline-none focus:border-ring"
        />
      </div>

      <button
        type="button"
        aria-label={t("browser.annotationRemoveAria")}
        onClick={() => void dispatch({ kind: "browser.removeAnnotation", id: item.id })}
        className="mt-0.5 inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-secondary hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

export function BrowserAnnotationTray() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const annotationMode = useSlice((s) => s.browserAnnotationMode);
  const annotations = useSlice((s) => s.browserAnnotations);

  if (!annotationMode && annotations.length === 0) return null;

  return (
    <div
      data-testid="solir-browser-annotation-tray"
      className="flex shrink-0 flex-col gap-2 border-t border-border bg-background px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Crosshair className="size-3.5 shrink-0 text-foreground" />
          <span className="text-xs font-semibold text-foreground">
            {t("browser.annotationTrayTitle")}
          </span>
          <Badge variant="outline">{annotations.length}</Badge>
          {annotationMode && (
            <span className="truncate text-[11px] text-muted-foreground">
              {t("browser.annotationPickerActiveHint")}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {annotations.length > 0 && (
            <>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void dispatch({ kind: "browser.clearAnnotations" })}
                className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
              >
                <Trash2 className="size-3" />
                <span>{t("browser.annotationClearAll")}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={() => void dispatch({ kind: "browser.submitAnnotationsBatch" })}
                className="h-7 gap-1.5 px-2.5 text-[11px]"
              >
                <Send className="size-3" />
                <span>
                  {t("browser.annotationSendBatch", { count: String(annotations.length) })}
                </span>
              </Button>
            </>
          )}
        </div>
      </div>

      {annotations.length === 0 && (
        <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
          {t("browser.annotationEmptyHint")}
        </p>
      )}

      {annotations.length > 0 && (
        <div className="max-h-40 space-y-1.5 overflow-y-auto pr-0.5">
          {annotations.map((item, index) => (
            <AnnotationRow key={item.id} item={item} index={index} />
          ))}
        </div>
      )}
    </div>
  );
}
