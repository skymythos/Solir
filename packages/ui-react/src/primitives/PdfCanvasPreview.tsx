import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronLeft, ChevronRight, FileText, Loader2 } from "lucide-react";
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from "pdfjs-dist/types/src/display/api";
import { useI18n, type MessageKey } from "../i18n";

export interface PdfCanvasPreviewProps {
  readonly rawBytes: Uint8Array | null;
  readonly textFallback?: string | null;
}

type PdfLoadStatus = "ready" | "unavailable";

interface PdfLoadState {
  readonly source: Uint8Array | null;
  readonly doc: PDFDocumentProxy | null;
  readonly pageCount: number;
  readonly status: PdfLoadStatus;
}

const FALLBACK_MESSAGE_KEYS: Readonly<Record<"empty" | "unavailable", MessageKey>> = {
  empty: "preview.pdfEmpty",
  unavailable: "preview.pdfUnavailable",
};

function hasCanvas2DContext(canvas: HTMLCanvasElement | null): boolean {
  if (!canvas) return false;
  if (typeof navigator !== "undefined" && /\bjsdom\b/i.test(navigator.userAgent)) return false;
  try {
    return Boolean(canvas.getContext("2d"));
  } catch {
    return false;
  }
}

function resolveCanvasClass(showCanvas: boolean): string {
  if (showCanvas) return "max-w-full rounded-md border border-border shadow-xs";
  return "hidden";
}

function derivePdfViewState(rawBytes: Uint8Array | null, loadState: PdfLoadState) {
  const hasBytes = Boolean(rawBytes && rawBytes.byteLength > 0);
  if (!hasBytes) {
    return {
      activeDoc: null as PDFDocumentProxy | null,
      pageCount: 0,
      loading: false,
      fallbackReason: "empty" as "empty" | "unavailable" | null,
    };
  }
  const settled = loadState.source === rawBytes;
  if (!settled) {
    return { activeDoc: null, pageCount: 0, loading: true, fallbackReason: null };
  }
  if (loadState.status === "ready") {
    return {
      activeDoc: loadState.doc,
      pageCount: loadState.pageCount,
      loading: false,
      fallbackReason: null,
    };
  }
  return { activeDoc: null, pageCount: 0, loading: false, fallbackReason: "unavailable" as const };
}

function usePdfDocument(
  rawBytes: Uint8Array | null,
  canvasRef: RefObject<HTMLCanvasElement | null>
) {
  const [loadState, setLoadState] = useState<PdfLoadState>({
    source: null,
    doc: null,
    pageCount: 0,
    status: "unavailable",
  });
  const [pageSelection, setPageSelection] = useState<{
    readonly source: Uint8Array | null;
    readonly page: number;
  }>({ source: null, page: 1 });

  const { activeDoc, pageCount, loading, fallbackReason } = derivePdfViewState(rawBytes, loadState);
  let pageNumber = 1;
  if (pageSelection.source === rawBytes) pageNumber = pageSelection.page;

  useEffect(() => {
    if (!rawBytes || rawBytes.byteLength === 0) return;
    let cancelled = false;
    let task: PDFDocumentLoadingTask | undefined;
    const dataCopy = rawBytes.slice();

    void Promise.resolve()
      .then(async () => {
        if (!hasCanvas2DContext(canvasRef.current)) {
          throw new Error("canvas-unavailable");
        }
        const pdfjs = await import("../lib/pdf");
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
          import.meta.url
        ).href;
        task = pdfjs.getDocument({ data: dataCopy });
        const doc = await task.promise;
        if (cancelled) return;
        setLoadState({ source: rawBytes, doc, pageCount: doc.numPages, status: "ready" });
      })
      .catch(() => {
        if (cancelled) return;
        setLoadState({ source: rawBytes, doc: null, pageCount: 0, status: "unavailable" });
      });

    return () => {
      cancelled = true;
      if (task) void task.destroy();
    };
  }, [rawBytes, canvasRef]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!activeDoc || !canvas) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    void activeDoc
      .getPage(pageNumber)
      .then(async (page) => {
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 1.35 });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        renderTask = page.render({ canvas, viewport });
        await renderTask.promise;
      })
      .catch(() => {
        if (cancelled) return;
        setLoadState({ source: rawBytes, doc: null, pageCount: 0, status: "unavailable" });
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [activeDoc, pageNumber, rawBytes, canvasRef]);

  const setPageNumber = (updater: (prev: number) => number) => {
    setPageSelection((prev) => {
      let base = 1;
      if (prev.source === rawBytes) base = prev.page;
      return { source: rawBytes, page: updater(base) };
    });
  };

  return { pageNumber, pageCount, loading, fallbackReason, setPageNumber };
}

function PdfToolbar({
  pageNumber,
  pageCount,
  onPrev,
  onNext,
}: {
  readonly pageNumber: number;
  readonly pageCount: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-secondary/40 px-2.5 py-1 text-[11px]">
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <FileText className="size-3.5 text-muted-foreground" />
        <span>{t("preview.pdfTitle")}</span>
      </span>
      {pageCount > 0 && (
        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={pageNumber <= 1}
            aria-label={t("preview.pdfPrevPage")}
            onClick={onPrev}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronLeft className="size-3.5" />
          </button>
          <span
            data-testid="solir-pdf-page-indicator"
            className="px-1.5 font-mono text-[10.5px] text-muted-foreground"
          >
            {t("preview.pdfPageIndicator", { current: pageNumber, total: pageCount })}
          </span>
          <button
            type="button"
            disabled={pageNumber >= pageCount}
            aria-label={t("preview.pdfNextPage")}
            onClick={onNext}
            className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md border border-border bg-card text-foreground disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ChevronRight className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

export function PdfCanvasPreview({ rawBytes, textFallback }: PdfCanvasPreviewProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { pageNumber, pageCount, loading, fallbackReason, setPageNumber } = usePdfDocument(
    rawBytes,
    canvasRef
  );

  return (
    <div
      data-testid="solir-pdf-preview"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background/40"
    >
      <PdfToolbar
        pageNumber={pageNumber}
        pageCount={pageCount}
        onPrev={() => setPageNumber((p) => Math.max(1, p - 1))}
        onNext={() => setPageNumber((p) => Math.min(pageCount, p + 1))}
      />
      <div className="solir-thin-scroll flex min-h-0 flex-1 flex-col items-center overflow-auto p-3">
        {loading && (
          <div className="flex flex-1 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            <span>{t("preview.pdfLoading")}</span>
          </div>
        )}
        {fallbackReason && (
          <div
            data-testid="solir-pdf-fallback"
            className="flex max-w-md flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-card/80 p-4 text-center text-xs text-muted-foreground"
          >
            <span>{t(FALLBACK_MESSAGE_KEYS[fallbackReason])}</span>
            {textFallback && (
              <pre className="solir-thin-scroll m-0 max-h-48 w-full overflow-auto rounded-lg bg-secondary/50 p-2 text-left font-mono text-[11px] text-foreground/85">
                {textFallback}
              </pre>
            )}
          </div>
        )}
        <canvas ref={canvasRef} className={resolveCanvasClass(fallbackReason === null)} />
      </div>
    </div>
  );
}
