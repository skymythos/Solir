import { useState } from "react";
import type { ConversationDetailMode, StreamBlock } from "@solir/protocol";
import { ChevronDown, ChevronRight, ExternalLink, FileDiff } from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";

const MAX_INLINE_DIFF_LINES = 5000;

function resolveVerbLabel(toolKind: string | undefined, t: TranslateFn): string {
  if (toolKind === "create") return t("stream.fileCreated");
  if (toolKind === "delete") return t("stream.fileDeleted");
  return t("stream.fileEdited");
}

function resolveDiffLineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) {
    return "text-muted-foreground bg-secondary/40";
  }
  if (line.startsWith("@@")) {
    return "text-primary/85 bg-primary/[0.06] font-medium";
  }
  if (line.startsWith("+")) {
    return "bg-[color-mix(in_srgb,var(--ok)_12%,transparent)] text-foreground";
  }
  if (line.startsWith("-")) {
    return "bg-destructive/10 text-foreground/85";
  }
  return "text-foreground/80";
}

function scanDiffLineCounts(content: string): { readonly added: number; readonly deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of content.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    if (line.startsWith("-")) deleted += 1;
  }
  return { added, deleted };
}

function countDiffStats(block: StreamBlock): { readonly added: number; readonly deleted: number } {
  const meta = block.meta;
  if (meta && (meta.added !== undefined || meta.deleted !== undefined)) {
    return { added: meta.added ?? 0, deleted: meta.deleted ?? 0 };
  }
  return scanDiffLineCounts(block.content);
}

function DiffExpandChevron({
  visible,
  expanded,
}: {
  readonly visible: boolean;
  readonly expanded: boolean;
}) {
  if (!visible) return null;
  if (expanded) return <ChevronDown className="size-3.5 text-muted-foreground" />;
  return <ChevronRight className="size-3.5 text-muted-foreground" />;
}

function UnifiedDiffPreview({
  content,
  onInspectWorkbench,
  t,
}: {
  readonly content: string;
  readonly onInspectWorkbench: () => void;
  readonly t: TranslateFn;
}) {
  const lines = content.split("\n");
  if (lines.length > MAX_INLINE_DIFF_LINES) {
    return (
      <div className="flex items-center justify-between gap-3 border-t border-border/55 bg-secondary/20 px-3 py-2.5 text-xs text-muted-foreground">
        <span>{t("stream.diffTooLarge", { lines: lines.length })}</span>
        <button
          type="button"
          onClick={onInspectWorkbench}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-[11px] font-medium text-foreground hover:bg-secondary"
        >
          <ExternalLink className="size-3" />
          <span>{t("stream.diffOpenWorkbench")}</span>
        </button>
      </div>
    );
  }
  return (
    <div className="solir-thin-scroll max-h-40 overflow-auto border-t border-border/55 bg-secondary/15 py-1 font-mono text-[11.5px] leading-[1.55]">
      {lines.map((line, idx) => (
        <div key={idx} className={cn("min-w-max whitespace-pre px-3", resolveDiffLineClass(line))}>
          {line || " "}
        </div>
      ))}
    </div>
  );
}

export function FileChangeDiffCard({
  block,
  detailMode,
}: {
  readonly block: StreamBlock;
  readonly detailMode: ConversationDetailMode;
}) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const filePath = block.meta?.filePath ?? block.title ?? "diff";
  const verb = resolveVerbLabel(block.meta?.toolKind, t);
  const stats = countDiffStats(block);
  const hasContent = block.content.trim().length > 0;
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? (detailMode === "STEPS_COMMANDS" && hasContent);

  const handleOpenWorkbench = () => {
    void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
    if (activeProjectId && block.meta?.filePath) {
      void dispatch({
        kind: "project.readFile",
        projectId: activeProjectId,
        path: block.meta.filePath,
      });
    }
  };

  return (
    <div
      data-testid={`solir-diff-card-${block.id}`}
      className="w-full min-w-0 max-w-full overflow-hidden rounded-xl border border-border/75 bg-card/90"
    >
      <div className="flex w-full min-w-0 items-center justify-between gap-2 px-3 py-2 text-xs">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setUserExpanded(!expanded)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          <FileDiff className="size-3.5 shrink-0 text-primary/80" />
          <span className="shrink-0 text-muted-foreground">{verb}</span>
          <span
            className="truncate font-mono text-[12px] font-medium text-foreground"
            title={filePath}
          >
            {filePath}
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[11px] font-medium tabular-nums">
            <span className="text-[var(--ok)]">+{stats.added}</span>{" "}
            <span className="text-destructive">-{stats.deleted}</span>
          </span>
          <button
            type="button"
            title={t("stream.diffOpenWorkbench")}
            aria-label={t("stream.diffOpenWorkbench")}
            onClick={handleOpenWorkbench}
            className="inline-flex cursor-pointer items-center rounded p-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ExternalLink className="size-3" />
          </button>
          <DiffExpandChevron visible={hasContent} expanded={expanded} />
        </div>
      </div>
      {expanded && hasContent && (
        <UnifiedDiffPreview
          content={block.content}
          onInspectWorkbench={handleOpenWorkbench}
          t={t}
        />
      )}
    </div>
  );
}
