import type { StreamBlock } from "@solir/protocol";
import { GitMerge, Info } from "lucide-react";
import type { TranslateFn } from "../i18n";
import { FailedMessage } from "./FailedMessage";
import { InlineTextWithThreads } from "./ThreadShortcutButton";
function MergeReceipt({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  const [title, ...files] = block.content.split("\n");
  return (
    <div data-testid="merged-change" className="rounded-xl border px-3 py-2 text-xs">
      <div className="flex items-center gap-2">
        <GitMerge className="size-4 text-emerald-500" aria-hidden="true" />
        {files.length > 0 && t("thread.merged")}
        <code className="truncate">{title}</code>
      </div>
      {files.length > 0 && (
        <div className="mt-1 max-h-32 overflow-auto break-all whitespace-pre-wrap font-mono text-muted-foreground">
          {files.join("\n")}
        </div>
      )}
    </div>
  );
}

function CompactionDivider({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  return (
    <div
      data-testid={`solir-compaction-divider-${block.id}`}
      className="flex w-full items-center gap-3 py-1 text-[11.5px] text-muted-foreground"
    >
      <span className="h-px flex-1 bg-border/75" aria-hidden="true" />
      <span className="shrink-0 font-medium">{block.title ?? t("stream.compactedTitle")}</span>
      <span className="h-px flex-1 bg-border/75" aria-hidden="true" />
    </div>
  );
}

export function NoticeBlockCard({
  block,
  t,
}: {
  readonly block: StreamBlock;
  readonly t: TranslateFn;
}) {
  if (block.id.startsWith("blk-notice-merged-")) return <MergeReceipt block={block} t={t} />;
  if (block.id.startsWith("blk-notice-no-check-"))
    return <p className="text-xs text-muted-foreground">{t("thread.noCheck")}</p>;
  if (block.meta?.toolKind === "compaction") return <CompactionDivider block={block} t={t} />;
  if (block.id.startsWith("blk-notice-fail-") && block.meta?.isError) {
    const [summary, ...lines] = block.content.split("\n");
    return (
      <details className="min-w-0 rounded-lg border border-destructive/30 px-3 py-2 text-xs">
        <summary className="cursor-pointer text-destructive">
          {t("thread.testFailure")} · {summary}
        </summary>
        <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-all text-muted-foreground">
          {lines.join("\n")}
        </pre>
      </details>
    );
  }
  if (block.meta?.isError) return <FailedMessage block={block} t={t} />;
  return <NoticeText block={block} t={t} />;
}

function NoticeText({ block, t }: { readonly block: StreamBlock; readonly t: TranslateFn }) {
  return (
    <div className="flex w-full min-w-0 max-w-full items-start gap-2 rounded-xl border border-border bg-secondary/50 px-3 py-2 text-xs text-muted-foreground">
      <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
        {block.meta?.toolKind === "image_path_only" && t("agent.imageFallback")}
        {block.meta?.toolKind !== "image_path_only" && (
          <InlineTextWithThreads text={block.content} />
        )}
      </span>
    </div>
  );
}
