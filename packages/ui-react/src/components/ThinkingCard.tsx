import { useState } from "react";
import type { StreamBlock } from "@solir/protocol";
import { ChevronDown, ChevronRight, Sparkles } from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { formatShortDuration } from "../lib/turnActivityModel";
import { MarkdownContent } from "./MarkdownContent";

function resolveThinkingLabel(block: StreamBlock, isStreaming: boolean, t: TranslateFn): string {
  if (isStreaming) return t("stream.thinkingNow");
  const durationText = formatShortDuration(block.meta?.durationMs ?? 0);
  if (durationText) return t("stream.thoughtFor", { duration: durationText });
  return block.title ?? t("stream.reasoningTrace");
}

function DisclosureChevron({ expanded }: { readonly expanded: boolean }) {
  if (expanded) return <ChevronDown className="size-3.5 shrink-0" />;
  return <ChevronRight className="size-3.5 shrink-0" />;
}

export function ThinkingCard({ block }: { readonly block: StreamBlock }) {
  const { t } = useI18n();
  const isStreaming = Boolean(block.streaming);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? isStreaming;
  const headerLabel = resolveThinkingLabel(block, isStreaming, t);

  return (
    <div
      data-testid={`solir-thinking-card-${block.id}`}
      className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border/65 bg-secondary/35 px-3 py-2"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setUserExpanded(!expanded)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Sparkles className="size-3.5 shrink-0 text-primary/80" />
          <span className="truncate">{headerLabel}</span>
          {isStreaming && (
            <span
              className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary"
              aria-hidden="true"
            />
          )}
        </span>
        <DisclosureChevron expanded={expanded} />
      </button>
      {expanded && block.content && (
        <div className="mt-2 border-t border-border/55 pt-2 text-[12.5px] leading-relaxed text-muted-foreground">
          <MarkdownContent content={block.content} />
        </div>
      )}
    </div>
  );
}
