import { FilePathLabel } from "../FilePathLabel";
import { DiffToolbar } from "./DiffToolbar";
import { useDiffPosition } from "../../primitives/viewPosition";
import { lazy, Suspense, useState, useMemo } from "react";
import { ChevronRight, FileDiff } from "lucide-react";
import type { DiffFileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import {
  isAnnotatableDiffLine,
  resolveDiffLineNumber,
  type DiffViewMode,
  type ParsedDiffLine,
} from "../../primitives/diffPatch";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { ScrollArea } from "../ui/primitives";
import { DiffNoteTrigger, DiffReviewNoteTray, InlineDiffNoteComposer } from "./DiffReviewNoteTray";
import { GitControlBar } from "./GitControlBar";

const DiffRenderer = lazy(() => import("../../primitives/DiffRenderer"));

interface DiffFilterSelection {
  readonly seededFocusPath: string | undefined;
  readonly path: string | null;
}

function fileButtonClass(isSelected: boolean): string {
  if (isSelected) return "bg-accent text-foreground font-medium border-border-strong";
  return "border-border/70 bg-card/70 text-muted-foreground hover:bg-secondary/70 hover:text-foreground";
}

function toggleComposingLine(current: string | null, lineId: string): string | null {
  if (current === lineId) return null;
  return lineId;
}

function selectVisibleDiffs(diffs: readonly DiffFileSummary[], path: string | null) {
  if (!path) return diffs;
  return diffs.filter((d) => d.path === path);
}

function resolveEffectiveDiffPath(sel: DiffFilterSelection, focusPath?: string): string | null {
  if (sel.seededFocusPath !== focusPath) return focusPath ?? null;
  return sel.path;
}

function compactOverview(files: readonly DiffFileSummary[]) {
  if (files.length < 2) return false;
  return (
    files.length > 12 || files.reduce((count, file) => count + file.added + file.deleted, 0) > 800
  );
}

interface DiffFilePatchCardProps {
  readonly compact: boolean;
  readonly file: DiffFileSummary;
  readonly projectId: string | null;
  readonly viewMode: DiffViewMode;
}

function DiffFilePatchCard({ compact, file, projectId, viewMode }: DiffFilePatchCardProps) {
  const { t } = useI18n();
  const dispatch = useDispatch();
  const [override, setCollapsed] = useState<boolean | null>(null);
  const collapsed = override ?? compact;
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
      className="overflow-clip rounded-xl border border-border bg-background"
    >
      <div className="sticky top-0 z-10 flex h-9 items-center gap-1.5 border-b border-border bg-card px-2 text-xs">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={t("diff.toggleFile", { path: file.path })}
          title={t("diff.toggleFile", { path: file.path })}
          onClick={() => setCollapsed(!collapsed)}
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            className={cn("size-3.5 transition-transform", !collapsed && "rotate-90")}
          />
        </button>
        <button
          type="button"
          disabled={!projectId}
          title={file.path}
          aria-label={file.path}
          className="flex min-w-0 cursor-pointer rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
          onClick={() =>
            void dispatch({
              kind: "project.readFile",
              projectId: projectId ?? undefined,
              path: file.path,
            })
          }
        >
          <FilePathLabel path={file.path} />
        </button>
        <span className="ml-auto flex shrink-0 items-center gap-1.5 pr-1 font-mono text-[11px] tabular-nums">
          <span className="text-[var(--ok)]">+{file.added}</span>
          <span className="text-destructive">-{file.deleted}</span>
        </span>
      </div>
      {(!collapsed || composingLineId !== null) && (
        <div hidden={collapsed}>
          <Suspense
            fallback={
              <pre className="overflow-auto p-2 font-mono text-[13px] leading-5">{file.patch}</pre>
            }
          >
            <DiffRenderer
              filePath={file.path}
              patch={file.patch}
              viewMode={viewMode}
              emptyLabel={t("diff.noPatch")}
              renderNoteTrigger={renderNoteTrigger}
              renderInlineComposer={renderInlineComposer}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}

export function RichDiffView({ focusPath }: { focusPath?: string }) {
  const { t } = useI18n();
  const diffs = useSlice((s) => s.diffs);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const [viewMode, setViewMode] = useState<DiffViewMode>("unified");
  const [selection, setSelection] = useState<DiffFilterSelection>(() => ({
    seededFocusPath: focusPath,
    path: focusPath ?? null,
  }));

  const selectedPath = resolveEffectiveDiffPath(selection, focusPath);
  const effectivePath = diffs.find((d) => d.path === selectedPath)?.path ?? null;
  const files = useMemo(
    () => JSON.stringify(diffs.map((file) => [file.path, file.added, file.deleted])),
    [diffs]
  );
  const viewportRef = useDiffPosition(files, Boolean(effectivePath));
  const visibleFiles = selectVisibleDiffs(diffs, effectivePath);
  const compact = compactOverview(visibleFiles);
  const selectPath = (nextPath: string | null) =>
    setSelection({ seededFocusPath: focusPath, path: nextPath });
  let clearFilter: (() => void) | undefined;
  if (effectivePath && diffs.length > 1) clearFilter = () => selectPath(null);

  return (
    <div data-testid="solir-rich-diff-view" className="flex h-full min-h-0 flex-col gap-2">
      <GitControlBar />

      <DiffToolbar viewMode={viewMode} setViewMode={setViewMode} clearFilter={clearFilter} />
      <DiffReviewNoteTray />

      {diffs.length > 1 && (
        <div className="solir-thin-scroll flex shrink-0 gap-1 overflow-x-auto pb-0.5">
          {diffs.map((file) => (
            <button
              key={file.path}
              type="button"
              aria-label={file.path + " +" + file.added + " -" + file.deleted}
              aria-pressed={effectivePath === file.path}
              onClick={() => selectPath(file.path)}
              className={cn(
                "inline-flex max-w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 py-1 font-mono text-[11.5px] tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                fileButtonClass(effectivePath === file.path)
              )}
            >
              <span className="flex min-w-0 max-w-[200px]">
                <FilePathLabel path={file.path} />
              </span>
              <span className="shrink-0 text-[var(--ok)]">+{file.added}</span>
              <span className="shrink-0 text-destructive">-{file.deleted}</span>
            </button>
          ))}
        </div>
      )}

      {diffs.length === 0 && (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-5 text-center">
          <FileDiff className="size-6 text-muted-foreground" />
          <div className="text-xs font-semibold text-foreground">{t("diff.emptyTitle")}</div>
          <p className="max-w-xs text-[11px] text-muted-foreground">{t("diff.emptyDesc")}</p>
        </div>
      )}

      {visibleFiles.length > 0 && (
        <ScrollArea key={effectivePath ?? ""} viewportRef={viewportRef} className="min-h-0 flex-1">
          <div className="space-y-2.5 pb-4">
            {visibleFiles.map((file) => (
              <DiffFilePatchCard
                key={file.path}
                compact={compact}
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
