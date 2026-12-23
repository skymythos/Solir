import { useMemo, useState, useCallback } from "react";
import { Image as ImageIcon } from "lucide-react";
import { useI18n } from "../i18n";

export interface ImageRichPreviewProps {
  readonly onRetry?: () => void;
  readonly compact?: boolean;
  readonly zoom?: number;
  readonly filePath: string;
  readonly content: string | null;
  readonly rawBytes: Uint8Array | null;
  readonly mediaType?: string | null;
}

function buildImageBlob(
  filePath: string,
  mediaType: string | null | undefined,
  rawBytes: Uint8Array | null,
  content: string | null
): Blob | null {
  if (typeof URL.createObjectURL !== "function") return null;
  const svg = /\.svg$/i.test(filePath) || mediaType === "image/svg+xml";
  if (svg && content?.trim()) return new Blob([content], { type: "image/svg+xml" });
  if (!rawBytes?.length) return null;
  const type = mediaType || "application/octet-stream";
  return new Blob([rawBytes.slice()], { type });
}

function useImageSource(blob: Blob | null) {
  const [result, report] = useState<{ source: Blob; width: number }>();
  const attach = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node || !blob) return;
      const url = URL.createObjectURL(blob);
      const loaded = () => report({ source: blob, width: node.naturalWidth });
      const failed = () => report({ source: blob, width: 0 });
      node.addEventListener("load", loaded);
      node.addEventListener("error", failed);
      node.src = url;
      return () => {
        node.removeEventListener("load", loaded);
        node.removeEventListener("error", failed);
        URL.revokeObjectURL(url);
      };
    },
    [blob]
  );
  let width;
  if (result?.source === blob) width = result.width;
  return { attach, width };
}

export function ImageRichPreview({
  compact,
  zoom = 1,
  filePath,
  mediaType,
  rawBytes,
  content,
  onRetry,
}: ImageRichPreviewProps) {
  const { t } = useI18n();
  const blob = useMemo(
    () => buildImageBlob(filePath, mediaType, rawBytes, content),
    [filePath, mediaType, rawBytes, content]
  );
  const { attach, width } = useImageSource(blob);
  if (!blob || width === 0)
    return (
      <output
        data-testid="solir-image-preview-empty"
        className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-xs text-muted-foreground"
      >
        <ImageIcon className="size-5 opacity-60" />
        <span>{t("preview.imageUnavailable")}</span>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="cursor-pointer rounded-md bg-secondary px-2 py-1 text-foreground"
          >
            {t("tool.retry")}
          </button>
        )}
      </output>
    );
  return (
    <div
      data-testid="solir-image-preview"
      data-compact={compact}
      className="solir-thin-scroll flex min-h-0 flex-1 items-center-safe justify-center-safe overflow-auto bg-background/40 p-4 pb-14 data-[compact=true]:flex-auto data-[compact=true]:p-3"
    >
      <img
        ref={attach}
        alt={filePath}
        style={{
          maxWidth: zoom * 100 + "%",
          maxHeight: zoom * 100 + "%",
          width: width && width * zoom,
        }}
        className="shrink-0 rounded-sm object-contain shadow-sm"
      />
    </div>
  );
}
