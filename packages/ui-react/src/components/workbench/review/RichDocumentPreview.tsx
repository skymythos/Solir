import { ImageRichPreview, type ImageRichPreviewProps } from "../../../primitives/ImageRichPreview";
import { MarkdownContent } from "../../MarkdownContent";
import { DelimitedTablePreview } from "../../../primitives/DelimitedTablePreview";
import { MermaidDiagram } from "../../../primitives/MermaidDiagram";
import { PdfCanvasPreview } from "../../../primitives/PdfCanvasPreview";

export type RichPreviewKind = "markdown" | "csv" | "tsv" | "pdf" | "image" | "svg";

const EXTENSION_PREVIEW_KIND: Readonly<Record<string, RichPreviewKind>> = {
  md: "markdown",
  markdown: "markdown",
  ico: "image",
  bmp: "image",
  avif: "image",
  apng: "image",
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
    if (byExt && typeof byExt === "string") return byExt;
  }
  return fromMediaType(mediaType);
}
function fromMediaType(mediaType?: string | null): RichPreviewKind | null {
  const mime = (mediaType ?? "").split(";", 1)[0]?.toLowerCase().trim() ?? "";
  if (mime === "application/pdf") return "pdf";
  if (mime === "image/svg+xml") return "svg";
  if (/^image\/(png|jpe?g|bmp|x-icon|webp|avif|apng|gif)$/.test(mime)) return "image";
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

interface RichDocumentPreviewProps extends ImageRichPreviewProps {
  readonly initialPage?: number;
  readonly onPage?: (page: number) => void;
  readonly kind: RichPreviewKind;
}

export function RichDocumentPreview({
  zoom,
  onRetry,
  compact,
  initialPage,
  onPage,
  filePath,
  kind,
  content,
  rawBytes,
  mediaType,
}: RichDocumentPreviewProps) {
  if (kind === "markdown") return <MarkdownRichPreview content={content ?? ""} />;
  if (kind === "csv") return <DelimitedTablePreview content={content ?? ""} delimiter="," />;
  if (kind === "tsv") return <DelimitedTablePreview content={content ?? ""} delimiter={"\t"} />;
  if (kind === "pdf")
    return (
      <PdfCanvasPreview
        onRetry={onRetry}
        initialPage={initialPage}
        compact={compact}
        zoom={zoom}
        onPage={onPage}
        rawBytes={rawBytes}
        textFallback={content}
      />
    );
  return (
    <ImageRichPreview
      onRetry={onRetry}
      compact={compact}
      zoom={zoom}
      filePath={filePath}
      mediaType={mediaType}
      rawBytes={rawBytes}
      content={content}
    />
  );
}
