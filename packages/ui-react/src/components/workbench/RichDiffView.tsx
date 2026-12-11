import { useState } from "react";
import { FileDiff, RefreshCw } from "lucide-react";
import type { DiffFileSummary } from "@solir/protocol";
import { useI18n } from "../../i18n";
import { cn } from "../../lib/utils";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/primitives";

type DiffLineKind = "hunk" | "add" | "del" | "meta" | "ctx";

interface ParsedDiffLine {
  readonly id: string;
  readonly kind: DiffLineKind;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

const LINE_STYLE_MAP: Readonly<Record<DiffLineKind, string>> = {
  hunk: "bg-[var(--diff-hunk-bg)] text-primary font-semibold",
  add: "bg-[var(--diff-add-bg)] text-[var(--ok)]",
  del: "bg-[var(--diff-del-bg)] text-destructive",
  meta: "bg-secondary/40 text-muted-foreground",
  ctx: "text-foreground/85",
};

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function classifyDiffLine(raw: string): DiffLineKind {
  if (raw.startsWith("@@")) return "hunk";
  if (raw.startsWith("+++") || raw.startsWith("---") || raw.startsWith("diff --git")) {
    return "meta";
  }
  if (raw.startsWith("+")) return "add";
  if (raw.startsWith("-")) return "del";
  return "ctx";
}

function parseHunkStart(line: string, fallbackOld: number, fallbackNew: number) {
  const m = HUNK_HEADER_RE.exec(line);
  if (!m) return { oldNum: fallbackOld, newNum: fallbackNew };
  return { oldNum: Number(m[1]), newNum: Number(m[2]) };
}

function parseUnifiedPatch(filePath: string, patch: string): readonly ParsedDiffLine[] {
  if (!patch.trim()) return [];
  const rawLines = patch.split("\n");
  const out: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx] ?? "";
    const kind = classifyDiffLine(line);
    if (kind === "hunk") {
      const next = parseHunkStart(line, oldNum, newNum);
      oldNum = next.oldNum;
      newNum = next.newNum;
      out.push({ id: `${filePath}:${idx}`, kind, oldLine: null, newLine: null, text: line });
      continue;
    }
    if (kind === "add") {
      out.push({ id: `${filePath}:${idx}`, kind, oldLine: null, newLine: newNum, text: line });
      newNum += 1;
      continue;
    }
    if (kind === "del") {
      out.push({ id: `${filePath}:${idx}`, kind, oldLine: oldNum, newLine: null, text: line });
      oldNum += 1;
      continue;
    }
    if (kind === "meta") {
      out.push({ id: `${filePath}:${idx}`, kind, oldLine: null, newLine: null, text: line });
      continue;
    }
    out.push({ id: `${filePath}:${idx}`, kind, oldLine: oldNum, newLine: newNum, text: line });
    oldNum += 1;
    newNum += 1;
  }
  return out;
}

function fileButtonClass(isSelected: boolean): string {
  if (isSelected) {
    return "bg-accent text-foreground font-medium border-border-strong";
  }
  return "border-border/70 bg-card/70 text-muted-foreground hover:bg-secondary/70 hover:text-foreground";
}

function formatLineNumber(num: number | null): string {
  if (num === null || num <= 0) return "";
  return String(num);
}

function DiffFilePatchCard({ file }: { file: DiffFileSummary }) {
  const { t } = useI18n();
  const lines = parseUnifiedPatch(file.path, file.patch);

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
      {lines.length === 0 && (
        <div className="px-3 py-2.5 text-xs text-muted-foreground">{t("diff.noPatch")}</div>
      )}
      {lines.length > 0 && (
        <div className="solir-thin-scroll overflow-x-auto font-mono text-[11px] leading-5">
          {lines.map((line) => (
            <div
              key={line.id}
              data-diff-line={line.kind}
              className={cn("flex min-w-max items-stretch", LINE_STYLE_MAP[line.kind])}
            >
              <span className="w-9 shrink-0 select-none border-r border-border/50 px-1.5 text-right text-[10px] text-muted-foreground/80">
                {formatLineNumber(line.oldLine)}
              </span>
              <span className="w-9 shrink-0 select-none border-r border-border/50 px-1.5 text-right text-[10px] text-muted-foreground/80">
                {formatLineNumber(line.newLine)}
              </span>
              <span className="whitespace-pre px-2.5">{line.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function selectVisibleDiffs(
  diffs: readonly DiffFileSummary[],
  effectivePath: string | null
): readonly DiffFileSummary[] {
  if (!effectivePath) return diffs;
  const matched = diffs.filter((d) => d.path === effectivePath);
  if (matched.length > 0) return matched;
  return diffs;
}

interface DiffFilterSelection {
  readonly seededFocusPath: string | undefined;
  readonly path: string | null;
}

function resolveEffectiveDiffPath(
  selection: DiffFilterSelection,
  focusPath: string | undefined
): string | null {
  if (selection.seededFocusPath !== focusPath) {
    return focusPath ?? null;
  }
  return selection.path;
}

export function RichDiffView({ focusPath }: { focusPath?: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const diffs = useSlice((s) => s.diffs);
  const activeProjectId = useSlice((s) => s.activeProjectId);
  const [selection, setSelection] = useState<DiffFilterSelection>(() => ({
    seededFocusPath: focusPath,
    path: focusPath ?? null,
  }));

  const effectivePath = resolveEffectiveDiffPath(selection, focusPath);
  const visibleFiles = selectVisibleDiffs(diffs, effectivePath);

  const selectPath = (nextPath: string | null) => {
    setSelection({ seededFocusPath: focusPath, path: nextPath });
  };

  return (
    <div data-testid="solir-rich-diff-view" className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2 px-0.5">
        <span className="text-[11px] font-medium text-muted-foreground">
          {t("diff.filesCount", { count: diffs.length })}
        </span>
        <div className="flex items-center gap-1">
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
              <DiffFilePatchCard key={file.path} file={file} />
            ))}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}
