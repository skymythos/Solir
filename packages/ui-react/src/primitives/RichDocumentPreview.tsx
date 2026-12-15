import { useEffect, useRef } from "react";
import { Image as ImageIcon } from "lucide-react";
import { MarkdownContent } from "../components/MarkdownContent";
import { useI18n } from "../i18n";
import { DelimitedTablePreview } from "./DelimitedTablePreview";
import { MermaidDiagram } from "./MermaidDiagram";
import { PdfCanvasPreview } from "./PdfCanvasPreview";

export type RichPreviewKind = "markdown" | "csv" | "tsv" | "pdf" | "image" | "svg";

const EXTENSION_PREVIEW_KIND: Readonly<Record<string, RichPreviewKind>> = {
  md: "markdown",
  mdx: "markdown",
  csv: "csv",
  tsv: "tsv",
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  svg: "svg",
};

const EXTENSION_IMAGE_MIME: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  svg: "image/svg+xml",
};

const DEFAULT_PREVIEW_KINDS: ReadonlySet<RichPreviewKind> = new Set(["pdf", "image", "svg"]);
const MERMAID_FENCE_RE = /```mermaid[ \t]*\r?\n([\s\S]*?)```/g;

function lowerExtension(filePath: string): string {
  const base = filePath.split("/").pop() ?? "";
  const idx = base.lastIndexOf(".");
  if (idx <= 0 || idx === base.length - 1) return "";
  return base.slice(idx + 1).toLowerCase();
}

export function detectRichPreviewKind(
  filePath: string | null,
  mediaType?: string | null
): RichPreviewKind | null {
  if (filePath) {
    const byExt = EXTENSION_PREVIEW_KIND[lowerExtension(filePath)];
    if (byExt) return byExt;
  }
  const mime = (mediaType ?? "").toLowerCase().trim();
  if (mime === "application/pdf") return "pdf";
  if (mime === "image/svg+xml") return "svg";
  if (mime.startsWith("image/")) return "image";
  if (mime === "text/markdown") return "markdown";
  if (mime === "text/csv") return "csv";
  if (mime === "text/tab-separated-values") return "tsv";
  return null;
}

export function isDefaultPreviewKind(kind: RichPreviewKind | null): boolean {
  if (!kind) return false;
  return DEFAULT_PREVIEW_KINDS.has(kind);
}

interface MarkdownSegment {
  readonly kind: "markdown" | "mermaid";
  readonly body: string;
}

function splitMarkdownMermaid(content: string): readonly MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  let cursor = 0;
  for (const match of content.matchAll(MERMAID_FENCE_RE)) {
    const start = match.index ?? 0;
    const before = content.slice(cursor, start).trim();
    if (before.length > 0) segments.push({ kind: "markdown", body: before });
    segments.push({ kind: "mermaid", body: (match[1] ?? "").trim() });
    cursor = start + match[0].length;
  }
  const tail = content.slice(cursor).trim();
  if (tail.length > 0) segments.push({ kind: "markdown", body: tail });
  return segments;
}

function MarkdownRichPreview({ content }: { readonly content: string }) {
  const segments = splitMarkdownMermaid(content);
  return (
    <div
      data-testid="solir-markdown-preview"
      className="solir-thin-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3"
    >
      {segments.map((seg, idx) => {
        if (seg.kind === "mermaid") {
          return <MermaidDiagram key={`m-${idx}`} code={seg.body} />;
        }
        return <MarkdownContent key={`md-${idx}`} content={seg.body} />;
      })}
    </div>
  );
}

function buildImageBlob(
  filePath: string,
  mediaType: string | null | undefined,
  rawBytes: Uint8Array | null,
  content: string | null
): Blob | null {
  const ext = lowerExtension(filePath);
  const mime = mediaType || EXTENSION_IMAGE_MIME[ext] || "application/octet-stream";
  if (rawBytes && rawBytes.byteLength > 0) {
    return new Blob([rawBytes.slice()], { type: mime });
  }
  if (ext === "svg" && content && content.trim().length > 0) {
    return new Blob([content], { type: "image/svg+xml" });
  }
  return null;
}

function canCreateObjectUrl(): boolean {
  return typeof URL !== "undefined" && typeof URL.createObjectURL === "function";
}

function ImageRichPreview({
  filePath,
  mediaType,
  rawBytes,
  content,
}: {
  readonly filePath: string;
  readonly mediaType?: string | null;
  readonly rawBytes: Uint8Array | null;
  readonly content: string | null;
}) {
  const { t } = useI18n();
  const imgRef = useRef<HTMLImageElement | null>(null);
  const hasPayload = Boolean(
    canCreateObjectUrl() && buildImageBlob(filePath, mediaType, rawBytes, content)
  );

  useEffect(() => {
    const img = imgRef.current;
    if (!img || !canCreateObjectUrl()) return;
    const blob = buildImageBlob(filePath, mediaType, rawBytes, content);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    img.src = url;
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [filePath, mediaType, rawBytes, content]);

  if (!hasPayload) {
    return (
      <div
        data-testid="solir-image-preview-empty"
        className="flex flex-1 flex-col items-center justify-center gap-1.5 p-4 text-xs text-muted-foreground"
      >
        <ImageIcon className="size-5 opacity-60" />
        <span>{t("preview.imageUnavailable")}</span>
      </div>
    );
  }

  return (
    <div
      data-testid="solir-image-preview"
      className="solir-thin-scroll flex min-h-0 flex-1 items-center justify-center overflow-auto bg-background/40 p-4"
    >
      <img
        ref={imgRef}
        alt={filePath}
        className="max-h-full max-w-full rounded-lg border border-border object-contain shadow-xs"
      />
    </div>
  );
}

export interface RichDocumentPreviewProps {
  readonly filePath: string;
  readonly kind: RichPreviewKind;
  readonly content: string | null;
  readonly rawBytes: Uint8Array | null;
  readonly mediaType?: string | null;
}

export function RichDocumentPreview({
  filePath,
  kind,
  content,
  rawBytes,
  mediaType,
}: RichDocumentPreviewProps) {
  if (kind === "markdown") return <MarkdownRichPreview content={content ?? ""} />;
  if (kind === "csv") return <DelimitedTablePreview content={content ?? ""} delimiter="," />;
  if (kind === "tsv") return <DelimitedTablePreview content={content ?? ""} delimiter={"\t"} />;
  if (kind === "pdf") return <PdfCanvasPreview rawBytes={rawBytes} textFallback={content} />;
  return (
    <ImageRichPreview
      filePath={filePath}
      mediaType={mediaType}
      rawBytes={rawBytes}
      content={content}
    />
  );
}
