import { useMemo, type ReactNode } from "react";
import { tokenizeCode, type SyntaxToken } from "../../../lib/syntaxHighlight";
import { cn } from "../../../lib/utils";
import { useI18n } from "../../../i18n";
import { useDiffScroll } from "../../../primitives/useDiffScroll";
import { DiffTokens } from "../../../primitives/DiffTokens";
import {
  reviewLines,
  wordRanges,
  previewLines,
  type DiffHit,
  type ReviewMatches,
} from "../../../primitives/diffReview";
import {
  buildSplitDiffRows,
  formatDiffLineNumber,
  isAnnotatableDiffLine,
  stripDiffPrefix,
  type DiffLineKind,
  type DiffViewMode,
  type ParsedDiffLine,
  type SplitDiffRow,
} from "../../../primitives/diffPatch";
import { RichDocumentPreview } from "./RichDocumentPreview";
import type { SearchHit } from "../../../primitives/findMatches";

const lineStyles: Record<DiffLineKind, string> = {
  hunk: "bg-[var(--diff-hunk-bg)] text-muted-foreground",
  add: "bg-[var(--diff-add-bg)] text-foreground",
  del: "bg-[var(--diff-del-bg)] text-foreground",
  meta: "bg-secondary/40 text-muted-foreground",
  ctx: "text-foreground/85",
};

export interface DiffRendererProps {
  readonly filePath: string;
  readonly patch: string;
  readonly prepared?: readonly ParsedDiffLine[];
  readonly renderGap?: (line: ParsedDiffLine) => ReactNode;
  readonly viewMode: DiffViewMode;
  readonly emptyLabel: string;
  readonly wrap?: boolean;
  readonly words?: boolean;
  readonly hideImports?: boolean;
  readonly rich?: boolean;
  readonly matches?: ReviewMatches;
  readonly active?: DiffHit;
  readonly open?: (line: number, before?: boolean) => void;
  readonly selectedLines?: ReadonlySet<string>;
  readonly onLineMenu?: (line: ParsedDiffLine) => void;
  readonly renderHunk?: (line: ParsedDiffLine) => ReactNode;
  readonly renderNoteTrigger?: (line: ParsedDiffLine) => ReactNode;
  readonly renderInlineComposer?: (line: ParsedDiffLine) => ReactNode;
}

interface Model extends DiffRendererProps {
  readonly tokens: ReadonlyMap<string, readonly SyntaxToken[]>;
  readonly marks: ReadonlyMap<string, readonly SearchHit[]>;
}

function highlightDiff(filePath: string, lines: readonly ParsedDiffLine[]) {
  const code = lines.filter(isAnnotatableDiffLine);
  const rows = tokenizeCode(code.map((line) => stripDiffPrefix(line).code).join("\n"), filePath);
  return new Map(code.map((line, i) => [line.id, rows[i] ?? []] as const));
}

function LineNumber({
  num,
  m,
  before = false,
}: {
  num: number | null;
  m: Model;
  before?: boolean;
}) {
  const { t } = useI18n();
  const className =
    "min-w-8 shrink-0 select-none px-1.5 text-right text-[11px] tabular-nums text-muted-foreground";
  if (!num || !m.open) return <span className={className}>{formatDiffLineNumber(num)}</span>;
  return (
    <button
      type="button"
      onClick={() => m.open?.(num, before)}
      title={t("review.openLine", { line: num })}
      aria-label={t("review.openLine", { line: num })}
      className={cn(
        className,
        "cursor-pointer self-start hover:bg-foreground/5 hover:text-foreground hover:underline"
      )}
    >
      {num}
    </button>
  );
}

function Banner({ line, m }: { line: ParsedDiffLine; m: Model }) {
  const header = line.kind === "hunk" && m.renderHunk?.(line);
  if (line.kind === "hunk" && !line.gap && !header && m.renderGap)
    return (
      <span data-diff-line="hunk" className="sr-only">
        {line.text}
      </span>
    );
  return (
    <div
      data-diff-line={line.kind}
      className={cn(
        "group flex min-h-6 min-w-0 items-center justify-between gap-2 px-2 text-[11px]",
        lineStyles[line.kind]
      )}
    >
      {line.gap && m.renderGap?.(line)}
      {!line.gap && (
        <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</span>
      )}
      {header}
    </div>
  );
}

function LineContent({ m, line }: { m: Model; line: ParsedDiffLine }) {
  return (
    <span
      data-diff-viewport=""
      className={cn(
        "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]",
        m.wrap === false && "overflow-clip whitespace-pre [overflow-wrap:normal]"
      )}
    >
      <span
        data-diff-code=""
        className={cn(
          "block px-2",
          m.wrap === false && "w-max translate-x-[var(--diff-shift,0px)]"
        )}
      >
        <span
          className={cn(
            "me-1 select-none",
            line.kind === "add" && "text-[var(--ok)]",
            line.kind === "del" && "text-destructive"
          )}
        >
          {stripDiffPrefix(line).marker}
        </span>
        <DiffTokens
          tokens={m.tokens.get(line.id) ?? []}
          changes={m.marks.get(line.id)}
          hits={m.matches?.byLine.get(line.id)}
          active={m.active}
        />
      </span>
    </span>
  );
}
interface CellProps {
  line: ParsedDiffLine | null;
  m: Model;
  side?: "left" | "right";
}
function Cell({ line, m, side }: CellProps) {
  if (!line) return <div className="min-w-0 flex-1 bg-secondary/25" />;
  if (!isAnnotatableDiffLine(line)) return <Banner m={m} line={line} />;
  const showNote = side !== "left" || line.kind === "del";
  return (
    <div
      data-review-id={line.id}
      onContextMenu={() => m.onLineMenu?.(line)}
      data-diff-line={line.kind}
      data-active-result={m.active?.id === line.id}
      data-review-selected={m.selectedLines?.has(line.id)}
      className={cn(
        "group flex min-w-0 flex-1 items-stretch data-[review-selected=true]:bg-primary/15",
        lineStyles[line.kind]
      )}
    >
      {side !== "right" && <LineNumber num={line.oldLine} m={m} before />}
      {side !== "left" && <LineNumber num={line.newLine} m={m} />}
      <span className="flex w-5 shrink-0 items-start justify-center border-r border-border/40 select-none">
        {showNote && m.renderNoteTrigger?.(line)}
      </span>
      <LineContent m={m} line={line} />
    </div>
  );
}

function Pair({ row, m }: { row: SplitDiffRow; m: Model }) {
  if (row.kind === "banner") return <Banner m={m} line={row.line} />;
  return (
    <div>
      <div className="flex min-w-0 divide-x divide-border/60">
        <Cell m={m} line={row.left} side="left" />
        <Cell m={m} line={row.right} side="right" />
      </div>
      {row.left && row.left !== row.right && m.renderInlineComposer?.(row.left)}
      {row.right && m.renderInlineComposer?.(row.right)}
    </div>
  );
}

function Preview({ path, lines }: { path: string; lines: readonly ParsedDiffLine[] }) {
  const { t } = useI18n();
  return (
    <div className="grid grid-cols-2 divide-x divide-border">
      {(["add", "del"] as const).map((exclude) => (
        <div key={exclude} className="flex min-w-0 flex-col">
          <span className="bg-secondary/50 px-3 py-1 text-xs text-muted-foreground">
            {exclude === "add" && t("review.before")}
            {exclude === "del" && t("review.after")}
          </span>
          <RichDocumentPreview
            kind="markdown"
            filePath={path}
            content={previewLines(lines, exclude)}
            rawBytes={null}
          />
        </div>
      ))}
    </div>
  );
}

export default function DiffRenderer(props: DiffRendererProps) {
  const { filePath, patch, hideImports, words, viewMode } = props;
  const lines = useMemo(
    () => props.prepared ?? reviewLines(filePath, patch, hideImports),
    [filePath, patch, hideImports, props.prepared]
  );
  const rows = useMemo(() => buildSplitDiffRows(lines), [lines]);
  const tokens = useMemo(() => highlightDiff(filePath, lines), [filePath, lines]);
  const marks = useMemo(() => wordRanges((words && rows) || []), [rows, words]);
  const m = { ...props, tokens, marks };
  const { host, track } = useDiffScroll(props.active);
  if (!lines.length)
    return <div className="px-3 py-2.5 text-xs text-muted-foreground">{props.emptyLabel}</div>;
  if (props.rich && /\.mdx?$/i.test(filePath)) return <Preview path={filePath} lines={lines} />;
  return (
    <div
      ref={host}
      data-diff-view-mode={viewMode}
      className="min-w-0 overflow-clip font-mono text-[13px] leading-5"
    >
      {viewMode === "split" && rows.map((row) => <Pair key={row.key} row={row} m={m} />)}
      {viewMode === "unified" &&
        lines.map((line) => (
          <div key={line.id}>
            <Cell m={m} line={line} />
            {m.renderInlineComposer?.(line)}
          </div>
        ))}
      {props.wrap === false && (
        <div
          ref={track}
          data-diff-track=""
          className="solir-thin-scroll sticky bottom-0 z-[1] w-full overflow-x-auto overflow-y-hidden bg-background/60"
        >
          <div className="h-px" />
        </div>
      )}
    </div>
  );
}
