import { Crosshair, Send, X } from "lucide-react";
import { useI18n } from "../i18n";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";

export function ReviewAnnotationsQueue() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const annotations = useSlice((s) => s.browserAnnotations);

  return (
    <section data-testid="solir-review-annotations-queue" className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
          <Crosshair className="size-3" />
          <span>{t("review.annotationsSection")}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {annotations.length > 0 && (
            <button
              type="button"
              onClick={() => void dispatch({ kind: "browser.clearAnnotations" })}
              className="cursor-pointer text-[10.5px] text-muted-foreground hover:text-foreground"
            >
              {t("review.clearAnnotations")}
            </button>
          )}
          <Badge variant="outline">{annotations.length}</Badge>
        </div>
      </div>

      {annotations.length === 0 && (
        <p className="rounded-lg border border-dashed border-border px-2.5 py-2 text-[11px] text-muted-foreground">
          {t("review.noAnnotations")}
        </p>
      )}

      {annotations.length > 0 && (
        <div className="space-y-1.5">
          {annotations.map((item, idx) => (
            <div key={item.id} className="space-y-1 rounded-xl border border-border bg-card/90 p-2">
              <div className="flex items-center justify-between gap-1.5">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-foreground font-mono text-[9.5px] font-bold text-background">
                    {idx + 1}
                  </span>
                  <span className="truncate font-mono text-[11px] text-foreground">
                    {item.selector}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={t("browser.annotationRemoveAria")}
                  onClick={() => void dispatch({ kind: "browser.removeAnnotation", id: item.id })}
                  className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              </div>
              <div className="line-clamp-2 text-[11px] text-muted-foreground">
                {item.comment.trim() || item.textExcerpt || t("review.annotationNoComment")}
              </div>
            </div>
          ))}
          <Button
            type="button"
            size="sm"
            disabled={annotations.some((item) => item.editing)}
            className="h-7 w-full gap-1.5 text-[11px]"
            onClick={() => void dispatch({ kind: "browser.submitAnnotationsBatch" })}
          >
            <Send className="size-3" />
            <span>{t("review.sendAnnotationsBatch", { count: String(annotations.length) })}</span>
          </Button>
        </div>
      )}
    </section>
  );
}
