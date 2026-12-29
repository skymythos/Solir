import { useMemo, useState } from "react";
import type { ConversationDetailMode, StreamBlock } from "@solir/protocol";
import { ChevronDown, ChevronRight, ExternalLink, FileDiff } from "lucide-react";
import { useI18n, type TranslateFn } from "../i18n";
import { parseUnifiedPatch, type ParsedDiffLine, type DiffLineKind } from "../primitives/diffPatch";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { IconTooltip } from "./ui/tooltip";

const MAX_INLINE_DIFF_LINES = 5000;

function resolveVerbLabel(toolKind: string | undefined, t: TranslateFn): string {
  if (toolKind === "create") return t("stream.fileCreated");
  if (toolKind === "delete") return t("stream.fileDeleted");
  return t("stream.fileEdited");
}

const lineClasses: Record<DiffLineKind, string> = {
  meta: "text-muted-foreground bg-secondary/40",
  hunk: "text-primary/85 bg-primary/[0.06] font-medium",
  add: "bg-[color-mix(in_srgb,var(--ok)_12%,transparent)] text-foreground",
  del: "bg-destructive/10 text-foreground/85",
  ctx: "text-foreground/80",
};

function diffStats(block: StreamBlock, lines: readonly ParsedDiffLine[]) {
  let added = 0;
  let deleted = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    if (line.kind === "del") deleted += 1;
  }
  if (added || deleted) return { added, deleted };
  return { added: block.meta?.added ?? 0, deleted: block.meta?.deleted ?? 0 };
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
  lines,
  onInspectWorkbench,
  t,
}: {
  readonly lines: readonly ParsedDiffLine[];
  readonly onInspectWorkbench: () => void;
  readonly t: TranslateFn;
}) {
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
    <div className="solir-thin-scroll max-h-40 overflow-auto border-t border-border/55 bg-secondary/15 py-1 font-mono text-[13px] leading-5">
      {lines.map((line) => (
        <div key={line.id} className={cn("min-w-max whitespace-pre px-3", lineClasses[line.kind])}>
          {line.text || " "}
        </div>
      ))}
    </div>
  );
}

function useDiffPath(block: StreamBlock) {
  const base = useSlice(
    (s) =>
      s.sessions.find((v) => v.id === block.sessionId)?.worktreePath ||
      s.projects.find((v) => v.id === s.activeProjectId)?.dir
  );
  const path = block.meta?.filePath ?? block.title ?? "diff";
  let filePath = path.replace(/^\.\//, "");
  if (base && path.startsWith(`${base}/`)) filePath = path.slice(base.length + 1);
  const name = filePath.split("/").at(-1) || filePath;
  return { filePath, name };
}

import { openTurn } from "../lib/turnTab";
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
  const { filePath, name } = useDiffPath(block);
  let verb = resolveVerbLabel(block.meta?.toolKind, t);
  if (block.streaming) verb = t("stream.fileProposed");
  const lines = useMemo(
    () => parseUnifiedPatch(filePath, block.content),
    [filePath, block.content]
  );
  const stats = diffStats(block, lines);
  const hasContent = block.content.trim().length > 0;
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const expanded = userExpanded ?? (detailMode === "STEPS_COMMANDS" && hasContent);

  const handleOpenWorkbench = () => {
    if (block.meta?.turnId && activeProjectId) {
      let path: string | undefined;
      if (block.meta.filePath && !filePath.startsWith("/")) path = filePath;
      return openTurn(dispatch, t, { id: block.meta.turnId, sessionId: block.sessionId }, { path });
    }
    if (!block.meta?.filePath || filePath.startsWith("/")) {
      void dispatch({ kind: "ui.setWorkbenchTab", tab: "diff" });
      return;
    }
    void dispatch({
      kind: "workspaceTab.upsert",
      activate: true,
      tab: {
        id: `diff:${filePath}`,
        kind: "diff",
        title: name,
        targetId: filePath,
        order: 0,
        isPreview: true,
        projectId: activeProjectId ?? undefined,
      },
    });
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
            {name}
          </span>
          <DiffExpandChevron visible={hasContent} expanded={expanded} />
        </button>
        <div className="flex shrink-0 items-center gap-2">
          <span className="font-mono text-[11px] font-medium tabular-nums">
            <span className="text-[var(--ok)]">+{stats.added}</span>{" "}
            <span className="text-destructive">-{stats.deleted}</span>
          </span>
          {!block.streaming && (
            <IconTooltip label={t("stream.diffOpenWorkbench")}>
              <button
                type="button"
                aria-label={t("stream.diffOpenWorkbench")}
                onClick={handleOpenWorkbench}
                className="inline-flex cursor-pointer items-center rounded p-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <ExternalLink className="size-3" />
              </button>
            </IconTooltip>
          )}
        </div>
      </div>
      {expanded && hasContent && (
        <UnifiedDiffPreview lines={lines} onInspectWorkbench={handleOpenWorkbench} t={t} />
      )}
    </div>
  );
}
