import { useState } from "react";
import { Columns2, FileDiff, RefreshCw, Rows2 } from "lucide-react";
import type { DiffFileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import {
  isAnnotatableDiffLine,
  PierreDiffRenderer,
  resolveDiffLineNumber,
  type DiffViewMode,
  type ParsedDiffLine,
} from "../../primitives/PierreDiffRenderer";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";
import { DiffNoteTrigger, DiffReviewNoteTray, InlineDiffNoteComposer } from "./DiffReviewNoteTray";
import { GitControlBar } from "./GitControlBar";
import { PullRequestStatusCard } from "./PullRequestStatusCard";

interface DiffFilterSelection {
  readonly seededFocusPath: string | undefined;
  readonly path: string | null;
}

function fileButtonClass(isSelected: boolean): string {
  if (isSelected) return "bg-accent text-foreground font-medium border-border-strong";
  return "border-border/70 bg-card/70 text-muted-foreground hover:bg-secondary/70 hover:text-foreground";
}

function viewModeButtonClass(active: boolean): string {
  if (active) return "bg-card text-foreground shadow-2xs";
  return "text-muted-foreground hover:text-foreground";
}

function toggleComposingLine(current: string | null, lineId: string): string | null {
  if (current === lineId) return null;
  return lineId;
}

function selectVisibleDiffs(diffs: readonly DiffFileSummary[], path: string | null) {
  if (!path) return diffs;
  const matched = diffs.filter((d) => d.path === path);
  if (matched.length > 0) return matched;
  return diffs;
}

function resolveEffectiveDiffPath(sel: DiffFilterSelection, focusPath?: string): string | null {
  if (sel.seededFocusPath !== focusPath) return focusPath ?? null;
  return sel.path;
}

function DiffModeToggle({
  viewMode,
  onChange,
}: {
  readonly viewMode: DiffViewMode;
  readonly onChange: (mode: DiffViewMode) => void;
}) {
  const { t } = useI18n();
  return (
    <fieldset
      aria-label={t("diff.viewModeAria")}
      className="m-0 inline-flex items-center rounded-md border border-border bg-secondary/70 p-0.5 text-[10.5px]"
    >
      <button
        type="button"
        data-testid="solir-diff-mode-unified"
        aria-pressed={viewMode === "unified"}
        onClick={() => onChange("unified")}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors",
          viewModeButtonClass(viewMode === "unified")
        )}
      >
        <Rows2 className="size-3" />
        <span>{t("diff.modeUnified")}</span>
      </button>
      <button
        type="button"
        data-testid="solir-diff-mode-split"
        aria-pressed={viewMode === "split"}
        onClick={() => onChange("split")}
        className={cn(
          "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors",
          viewModeButtonClass(viewMode === "split")
        )}
      >
        <Columns2 className="size-3" />
        <span>{t("diff.modeSplit")}</span>
      </button>
    </fieldset>
  );
}

function DiffFilePatchCard({
  file,
  projectId,
  viewMode,
}: {
  readonly file: DiffFileSummary;
  readonly projectId: string | null;
  readonly viewMode: DiffViewMode;
}) {
  const { t } = useI18n();
  const [composingLineId, setComposingLineId] = useState<string | null>(null);

  const renderNoteTrigger = (line: ParsedDiffLine) => {
    if (!projectId || !isAnnotatableDiffLine(line)) return null;
    return (
      <DiffNoteTrigger
        active={composingLineId === line.id}
        onClick={() => setComposingLineId((prev) => toggleComposingLine(prev, line.id))}
      />
    );
  };

  const renderInlineComposer = (line: ParsedDiffLine) => {
    if (!projectId || composingLineId !== line.id) return null;
    return (
      <InlineDiffNoteComposer
        projectId={projectId}
        filePath={file.path}
        lineNumber={resolveDiffLineNumber(line)}
        lineText={line.text}
        onClose={() => setComposingLineId(null)}
      />
    );
  };

  return (
    <div
      data-testid={`solir-diff-card-${file.path}`}
      className="overflow-hidden rounded-xl border border-border bg-card"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border bg-secondary/50 px-3 py-1.5 text-xs">
        <span className="min-w-0 truncate font-mono font-medium text-foreground">{file.path}</span>
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px]">
          <Badge variant="ok">+{file.added}</Badge>
          <Badge variant="destructive">-{file.deleted}</Badge>
        </span>
      </div>
      <PierreDiffRenderer
        filePath={file.path}
        patch={file.patch}
        viewMode={viewMode}
        emptyLabel={t("diff.noPatch")}
        renderNoteTrigger={renderNoteTrigger}
        renderInlineComposer={renderInlineComposer}
      />
    </div>
  );
}

export function RichDiffView({ focusPath }: { focusPath?: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const diffs = useSlice((s) => s.diffs);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const [viewMode, setViewMode] = useState<DiffViewMode>("unified");
  const [selection, setSelection] = useState<DiffFilterSelection>(() => ({
    seededFocusPath: focusPath,
    path: focusPath ?? null,
  }));

  const effectivePath = resolveEffectiveDiffPath(selection, focusPath);
  const visibleFiles = selectVisibleDiffs(diffs, effectivePath);
  const selectPath = (nextPath: string | null) =>
    setSelection({ seededFocusPath: focusPath, path: nextPath });

  return (
    <div data-testid="solir-rich-diff-view" className="flex h-full min-h-0 flex-col gap-2">
      <GitControlBar />
      <PullRequestStatusCard />

      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("diff.filesCount", { count: diffs.length })}
        </span>
        <div className="flex items-center gap-1.5">
          <DiffModeToggle viewMode={viewMode} onChange={setViewMode} />
          {effectivePath && diffs.length > 1 && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 text-[11px]"
              onClick={() => selectPath(null)}
            >
              {t("maas.filterAll")}
            </Button>
          )}
          {activeProjectId && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t("diff.refreshAria")}
              onClick={() =>
                void dispatch({ kind: "project.refreshDiff", projectId: activeProjectId })
              }
            >
              <RefreshCw className="size-3" />
            </Button>
          )}
        </div>
      </div>

      <DiffReviewNoteTray />

      {diffs.length > 1 && (
        <div className="solir-thin-scroll flex gap-1 overflow-x-auto pb-0.5">
          {diffs.map((file) => (
            <button
              key={file.path}
              type="button"
              onClick={() => selectPath(file.path)}
              className={cn(
                "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[10.5px] transition-colors",
                fileButtonClass(effectivePath === file.path)
              )}
            >
              <span className="max-w-[160px] truncate">{file.path}</span>
              <span className="text-[var(--ok)]">+{file.added}</span>
              <span className="text-destructive">-{file.deleted}</span>
            </button>
          ))}
        </div>
      )}

      {diffs.length === 0 && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-card/60 p-5 text-center">
          <FileDiff className="size-6 text-muted-foreground" />
          <div className="text-xs font-semibold text-foreground">{t("diff.emptyTitle")}</div>
          <p className="max-w-xs text-[11px] text-muted-foreground">{t("diff.emptyDesc")}</p>
        </div>
      )}

      {visibleFiles.length > 0 && (
        <ScrollArea className="min-h-0 flex-1 pr-1">
          <div className="space-y-2.5 pb-4">
            {visibleFiles.map((file) => (
              <DiffFilePatchCard
                key={file.path}
                file={file}
                projectId={activeProjectId}
                viewMode={viewMode}
              />
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
