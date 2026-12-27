import { reviewLimits } from "@solir/stave";
import { useCallback } from "react";
import { Loader2 } from "lucide-react";
import { useI18n } from "../../i18n";
import { RichDocumentPreview } from "./review/RichDocumentPreview";
import type { FileReviewProps } from "./DiffFileActions";

interface Side {
  path: string;
  data: Uint8Array;
  mime: string;
  before?: boolean;
  retry: () => void;
}

function MediaSide({ path, data, mime, before, retry }: Side) {
  const { t } = useI18n();

  let badge = t("review.after");
  if (before) badge = t("review.before");
  const pdf = mime === "application/pdf";
  return (
    <section
      aria-label={badge}
      className="relative flex min-h-40 min-w-0 flex-col justify-center overflow-hidden bg-background"
    >
      {!data.length && (
        <p className="m-auto text-sm text-muted-foreground">
          {t((pdf && "review.noPdf") || "review.noImage")}
        </p>
      )}
      {!!data.length && (
        <RichDocumentPreview
          filePath={path}
          mediaType={mime}
          kind={(pdf && "pdf") || "image"}
          rawBytes={data}
          content={null}
          onRetry={retry}
          compact
        />
      )}
    </section>
  );
}

function useVisibleReviewMedia({ m, file }: FileReviewProps) {
  const { dispatch, media, phase } = m;
  const path = file.path;
  const entry = media?.get(path);
  const pending = [...(media?.values() ?? [])].filter((item) => item.status === "loading").length;
  const enabled = phase === "ready" && pending < reviewLimits.concurrentLoads;
  const request = useCallback(
    () => void dispatch({ kind: "review.media", path }),
    [dispatch, path]
  );
  const watch = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || entry || !enabled || typeof IntersectionObserver === "undefined") return;
      const observer = new IntersectionObserver((records) => {
        if (!records.at(-1)?.isIntersecting) return;
        observer.disconnect();
        request();
      });
      observer.observe(node);
      return () => observer.disconnect();
    },
    [entry, enabled, request]
  );
  return { watch, request, entry, enabled };
}

export function ReviewMediaPreview({ m, file }: FileReviewProps) {
  const { t } = useI18n();
  const { watch, request, entry, enabled } = useVisibleReviewMedia({ m, file });
  if (entry?.status === "ready") {
    const paired = entry.before.length > 0;

    return (
      <div
        data-testid="solir-diff-media"
        key={entry.id}
        data-paired={paired}
        className="grid min-w-0 grid-cols-1 gap-px bg-border data-[paired=true]:grid-cols-2"
      >
        {paired && (
          <MediaSide
            retry={m.refresh}
            path={file.path}
            mime={entry.mime}
            data={entry.before}
            before
          />
        )}
        <MediaSide retry={m.refresh} path={file.path} mime={entry.mime} data={entry.after} />
      </div>
    );
  }
  const loading = entry?.status === "loading";
  const failed = entry?.status === "failed";
  let label = t("review.preview");
  if (failed) label = t("tool.retry");
  return (
    <div
      ref={watch}
      className="flex min-h-40 flex-wrap items-center justify-center gap-2 px-3 text-xs text-muted-foreground"
    >
      {loading && (
        <output className="inline-flex gap-2">
          <Loader2 className="size-4 animate-spin" />
          {t("review.loading")}
        </output>
      )}
      {failed && <span>{t("review.mediaFailed")}</span>}
      {!loading && (
        <button
          className="cursor-pointer rounded-md bg-secondary px-2 py-1.5 text-foreground disabled:opacity-50"
          type="button"
          onClick={request}
          disabled={!enabled}
        >
          {label}
        </button>
      )}
    </div>
  );
}
