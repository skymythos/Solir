import { cn } from "../lib/utils";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useI18n } from "../i18n";

const multiplePages = 2;

export function PdfToolbar({
  compact,
  pageNumber,
  pageCount,
  onPrev,
  onNext,
}: {
  readonly compact?: boolean;
  readonly pageNumber: number;
  readonly pageCount: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}) {
  const { t } = useI18n();
  if (pageCount < multiplePages) return null;
  return (
    <div
      data-testid="solir-pdf-page-indicator"
      className={cn(
        "absolute end-2 top-2 z-10 flex items-center gap-0.5 rounded-full border border-border bg-popover/90 p-0.5 text-xs text-muted-foreground shadow-xs backdrop-blur-sm [&_button]:grid [&_button]:size-6 [&_button]:cursor-pointer [&_button]:place-items-center [&_button]:rounded-full [&_button]:hover:bg-secondary [&_button]:disabled:pointer-events-none [&_button]:disabled:opacity-35",
        compact &&
          "pointer-events-none end-0.5 top-0.5 opacity-0 group-hover/pdf:pointer-events-auto group-hover/pdf:opacity-100 group-focus-within/pdf:pointer-events-auto group-focus-within/pdf:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"
      )}
    >
      <button
        type="button"
        disabled={pageNumber <= 1}
        aria-label={t("preview.pdfPrevPage")}
        onClick={onPrev}
      >
        <ChevronLeft className="size-3.5" />
      </button>
      <span className="px-0.5 text-center tabular-nums">
        {t("preview.pdfPageIndicator", { current: pageNumber, total: pageCount })}
      </span>
      <button
        type="button"
        disabled={pageNumber >= pageCount}
        aria-label={t("preview.pdfNextPage")}
        onClick={onNext}
      >
        <ChevronRight className="size-3.5" />
      </button>
    </div>
  );
}
