import { useEffect, useRef, useState, type RefObject } from "react";
import { PdfToolbar } from "./PdfToolbar";
import { Loader2 } from "lucide-react";
import type { PDFDocumentProxy, PDFDocumentLoadingTask } from "pdfjs-dist/types/src/display/api";
import { useI18n } from "../i18n";

const pixelRatioLimit = 2;

interface PdfCanvasPreviewProps {
  readonly onRetry?: () => void;
  readonly zoom?: number;
  readonly compact?: boolean;
  readonly initialPage?: number;
  readonly onPage?: (page: number) => void;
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

function hasCanvas2DContext(canvas: HTMLCanvasElement | null): boolean {
  if (!canvas) return false;
  if (typeof navigator !== "undefined" && /\bjsdom\b/i.test(navigator.userAgent)) return false;
  try {
    return Boolean(canvas.getContext("2d"));
  } catch {
    return false;
  }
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
  canvasRef: RefObject<HTMLCanvasElement | null>,
  initialPage: number,
  zoom: number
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
  }>({ source: rawBytes, page: initialPage });

  const { activeDoc, pageCount, loading, fallbackReason } = derivePdfViewState(rawBytes, loadState);
  let pageNumber = 1;
  if (pageSelection.source === rawBytes && pageCount)
    pageNumber = Math.min(pageCount, pageSelection.page);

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
        const natural = page.getViewport({ scale: 1 });
        const scale = renderScale(natural.width, natural.height, canvas.clientWidth, zoom);
        const viewport = page.getViewport({ scale });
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
  }, [activeDoc, pageNumber, rawBytes, canvasRef, zoom]);

  const setPageNumber = (page: number) => {
    canvasRef.current?.parentElement?.scrollTo({ top: 0, left: 0 });
    setPageSelection({ source: rawBytes, page });
  };

  return { pageNumber, pageCount, loading, fallbackReason, setPageNumber };
}

function renderScale(width: number, height: number, displayWidth: number, zoom: number) {
  const target = Math.max(
    displayWidth * Math.min(pixelRatioLimit, window.devicePixelRatio || 1),
    900 * zoom
  );
  const scale = Math.min(
    target / width,
    4096 / width,
    4096 / height,
    Math.sqrt(8e6 / (width * height))
  );
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Invalid page dimensions");
  return scale;
}

export function PdfCanvasPreview({
  rawBytes,
  textFallback,
  onRetry,
  zoom = 1,
  initialPage = 1,
  compact,
  onPage,
}: PdfCanvasPreviewProps) {
  const { t } = useI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const { pageNumber, pageCount, loading, fallbackReason, setPageNumber } = usePdfDocument(
    rawBytes,
    canvasRef,
    initialPage,
    zoom
  );

  let label = t("preview.pdfUnavailable");
  if (fallbackReason === "empty") label = t("preview.pdfEmpty");
  return (
    <div
      data-testid="solir-pdf-preview"
      aria-label={t("preview.pdfTitle")}
      data-compact={compact}
      className="group/pdf relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background/40 data-[compact=true]:flex-auto"
    >
      <PdfToolbar
        compact={compact}
        pageNumber={pageNumber}
        pageCount={pageCount}
        onPrev={() => {
          setPageNumber(pageNumber - 1);
          onPage?.(pageNumber - 1);
        }}
        onNext={() => {
          setPageNumber(pageNumber + 1);
          onPage?.(pageNumber + 1);
        }}
      />
      <div
        data-compact={compact}
        className="solir-thin-scroll flex min-h-0 flex-1 flex-col items-center-safe overflow-auto p-3 pb-14 data-[compact=true]:flex-auto data-[compact=true]:justify-center-safe data-[compact=true]:pb-3"
      >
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
            <span>{label}</span>
            {onRetry && (
              <button
                type="button"
                className="cursor-pointer rounded-md bg-secondary px-2 py-1 text-foreground"
                onClick={onRetry}
              >
                {t("tool.retry")}
              </button>
            )}
            {textFallback && (
              <pre className="solir-thin-scroll m-0 max-h-48 w-full overflow-auto rounded-lg bg-secondary/50 p-2 text-left font-mono text-[11px] text-foreground/85">
                {textFallback}
              </pre>
            )}
          </div>
        )}
        <canvas
          style={{
            maxWidth: zoom * 100 + "%",
            width: zoom * 100 + "%",
            flexShrink: 0,
          }}
          ref={canvasRef}
          hidden={!!fallbackReason || loading}
          className="rounded-sm border border-border shadow-xs"
        />
      </div>
    </div>
  );
}
