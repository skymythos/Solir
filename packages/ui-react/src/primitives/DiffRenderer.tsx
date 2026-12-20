import type { ReactNode } from "react";
import { type SyntaxToken, tokenizeCode } from "../lib/syntaxHighlight";
import { CodeTokens } from "./CodeTokens";
import { cn } from "../lib/utils";
import {
  buildSplitDiffRows,
  formatDiffLineNumber,
  parseUnifiedPatch,
  isAnnotatableDiffLine,
  stripDiffPrefix,
  type DiffLineKind,
  type DiffViewMode,
  type ParsedDiffLine,
  type SplitDiffRow,
} from "./diffPatch";

const LINE_NUM_CLASS =
  "min-w-8 shrink-0 select-none border-r border-border/40 px-1 text-right text-[11px] tabular-nums text-muted-foreground";

const LINE_STYLE_MAP: Readonly<Record<DiffLineKind, string>> = {
  hunk: "bg-[var(--diff-hunk-bg)] text-muted-foreground",
  add: "bg-[var(--diff-add-bg)] text-foreground",
  del: "bg-[var(--diff-del-bg)] text-foreground",
  meta: "bg-secondary/40 text-muted-foreground",
  ctx: "text-foreground/85",
};

function highlightDiff(filePath: string, lines: readonly ParsedDiffLine[]) {
  const code = lines.filter(isAnnotatableDiffLine);
  const text = code.map((line) => stripDiffPrefix(line).code).join("\n");
  const rows = tokenizeCode(text, filePath);
  return new Map(code.map((line, i) => [line.id, rows[i] ?? []] as const));
}

function CodeLineContent({
  line,
  tokens,
}: {
  readonly line: ParsedDiffLine;
  readonly tokens?: readonly SyntaxToken[];
}) {
  if (!tokens)
    return (
      <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] px-2">{line.text}</span>
    );
  return (
    <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] px-2">
      <span
        className={cn(
          "select-none",
          line.kind === "add" && "text-[var(--ok)]",
          line.kind === "del" && "text-destructive"
        )}
      >
        {stripDiffPrefix(line).marker}
      </span>
      <CodeTokens tokens={tokens} />
    </span>
  );
}

function SplitCell({
  line,
  side,
  tokenMap,
  renderNoteTrigger,
}: {
  readonly line: ParsedDiffLine | null;
  readonly side: "left" | "right";
  readonly tokenMap: ReadonlyMap<string, readonly SyntaxToken[]>;
  readonly renderNoteTrigger?: (line: ParsedDiffLine) => ReactNode;
}) {
  if (!line) {
    return (
      <div className="flex min-w-0 flex-1 items-stretch bg-secondary/20">
        <span className={LINE_NUM_CLASS} />
        <span className="w-6 shrink-0 border-r border-border/40" />
        <span className="flex-1 px-2" />
      </div>
    );
  }
  let lineNum = line.oldLine;
  if (side === "right") lineNum = line.newLine;
  const showTrigger = side === "right" || line.kind === "del";

  return (
    <div
      data-diff-line={line.kind}
      className={cn("group flex min-w-0 flex-1 items-stretch", LINE_STYLE_MAP[line.kind])}
    >
      <span className={LINE_NUM_CLASS}>{formatDiffLineNumber(lineNum)}</span>
      <span className="flex w-6 shrink-0 select-none items-center justify-center border-r border-border/40">
        {showTrigger && renderNoteTrigger?.(line)}
      </span>
      <div className="min-w-0 flex-1 overflow-x-auto">
        <CodeLineContent line={line} tokens={tokenMap.get(line.id)} />
      </div>
    </div>
  );
}

function renderSplitRowComposers(
  row: Extract<SplitDiffRow, { kind: "pair" }>,
  renderInlineComposer?: (line: ParsedDiffLine) => ReactNode
): ReactNode {
  if (!renderInlineComposer) return null;
  let leftNode: ReactNode = null;
  if (row.left) leftNode = renderInlineComposer(row.left);
  let rightNode: ReactNode = null;
  if (row.right && row.right !== row.left) rightNode = renderInlineComposer(row.right);
  if (!leftNode && !rightNode) return null;
  return (
    <>
      {leftNode}
      {rightNode}
    </>
  );
}

function SplitDiffBody({
  rows,
  tokenMap,
  renderNoteTrigger,
  renderInlineComposer,
}: {
  readonly rows: readonly SplitDiffRow[];
  readonly tokenMap: ReadonlyMap<string, readonly SyntaxToken[]>;
  readonly renderNoteTrigger?: (line: ParsedDiffLine) => ReactNode;
  readonly renderInlineComposer?: (line: ParsedDiffLine) => ReactNode;
}) {
  return (
    <div
      data-diff-view-mode="split"
      className="solir-thin-scroll overflow-x-auto font-mono text-[13px] leading-5"
    >
      {rows.map((row) => {
        if (row.kind === "banner") {
          return (
            <div
              key={row.key}
              data-diff-line={row.line.kind}
              className={cn("flex min-w-full items-stretch px-2", LINE_STYLE_MAP[row.line.kind])}
            >
              <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{row.line.text}</span>
            </div>
          );
        }
        return (
          <div key={row.key}>
            <div className="flex min-w-[640px] divide-x divide-border/60">
              <SplitCell
                line={row.left}
                side="left"
                tokenMap={tokenMap}
                renderNoteTrigger={renderNoteTrigger}
              />
              <SplitCell
                line={row.right}
                side="right"
                tokenMap={tokenMap}
                renderNoteTrigger={renderNoteTrigger}
              />
            </div>
            {renderSplitRowComposers(row, renderInlineComposer)}
          </div>
        );
      })}
    </div>
  );
}

function reviewLines(lines: readonly ParsedDiffLine[]) {
  if (!lines.some((line) => line.kind === "hunk")) return lines;
  return lines.filter(
    (line) => line.kind !== "meta" || !/^(?:diff --git |index |[+]{3} |--- )/.test(line.text)
  );
}

export interface DiffRendererProps {
  readonly filePath: string;
  readonly patch: string;
  readonly viewMode: DiffViewMode;
  readonly emptyLabel: string;
  readonly renderNoteTrigger?: (line: ParsedDiffLine) => ReactNode;
  readonly renderInlineComposer?: (line: ParsedDiffLine) => ReactNode;
}

export default function DiffRenderer({
  filePath,
  patch,
  viewMode,
  emptyLabel,
  renderNoteTrigger,
  renderInlineComposer,
}: DiffRendererProps) {
  const lines = reviewLines(parseUnifiedPatch(filePath, patch));
  const tokenMap = highlightDiff(filePath, lines);

  if (lines.length === 0) {
    return <div className="px-3 py-2.5 text-xs text-muted-foreground">{emptyLabel}</div>;
  }

  if (viewMode === "split") {
    const splitRows = buildSplitDiffRows(lines);
    return (
      <SplitDiffBody
        rows={splitRows}
        tokenMap={tokenMap}
        renderNoteTrigger={renderNoteTrigger}
        renderInlineComposer={renderInlineComposer}
      />
    );
  }

  return (
    <div
      data-diff-view-mode="unified"
      className="solir-thin-scroll overflow-x-auto font-mono text-[13px] leading-5"
    >
      {lines.map((line) => (
        <div key={line.id}>
          <div
            data-diff-line={line.kind}
            className={cn("group flex min-w-0 items-stretch", LINE_STYLE_MAP[line.kind])}
          >
            {isAnnotatableDiffLine(line) && (
              <>
                <span className={LINE_NUM_CLASS}>{formatDiffLineNumber(line.oldLine)}</span>
                <span className={LINE_NUM_CLASS}>{formatDiffLineNumber(line.newLine)}</span>
                <span className="flex w-6 shrink-0 select-none items-center justify-center border-r border-border/40">
                  {renderNoteTrigger?.(line)}
                </span>
              </>
            )}
            <CodeLineContent line={line} tokens={tokenMap.get(line.id)} />
          </div>
          {renderInlineComposer?.(line)}
        </div>
      ))}
    </div>
  );
}
