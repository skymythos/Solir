import type { ReactNode } from "react";
import { SYNTAX_TONE_CLASSES, tokenizeCodeLine } from "../lib/syntaxHighlight";
import { cn } from "../lib/utils";
import {
  buildSplitDiffRows,
  formatDiffLineNumber,
  parseUnifiedPatch,
  resolveLightweightLang,
  stripDiffPrefix,
  type DiffLineKind,
  type DiffViewMode,
  type ParsedDiffLine,
  type SplitDiffRow,
} from "./pierreDiffParse";
import { useShikiLineTokens, type ShikiSpan } from "./pierreDiffShiki";

export type { DiffLineKind, DiffViewMode, ParsedDiffLine };
export { isAnnotatableDiffLine, resolveDiffLineNumber } from "./pierreDiffParse";

const LINE_NUM_CLASS =
  "w-9 shrink-0 select-none border-r border-border/50 px-1.5 text-right text-[10px] text-muted-foreground/80";

const LINE_STYLE_MAP: Readonly<Record<DiffLineKind, string>> = {
  hunk: "bg-[var(--diff-hunk-bg)] text-primary font-semibold",
  add: "bg-[var(--diff-add-bg)] text-[var(--ok)]",
  del: "bg-[var(--diff-del-bg)] text-destructive",
  meta: "bg-secondary/40 text-muted-foreground",
  ctx: "text-foreground/85",
};

function CodeLineContent({
  line,
  fallbackLang,
  shikiSpans,
}: {
  readonly line: ParsedDiffLine;
  readonly fallbackLang: string;
  readonly shikiSpans?: readonly ShikiSpan[];
}) {
  if (line.kind === "hunk" || line.kind === "meta") {
    return <span className="whitespace-pre px-2">{line.text}</span>;
  }
  const { marker, code } = stripDiffPrefix(line);
  if (shikiSpans && shikiSpans.length > 0) {
    return (
      <span className="whitespace-pre px-2">
        <span className="select-none opacity-80">{marker}</span>
        {shikiSpans.map((span, idx) => (
          <span key={idx} style={{ color: span.color }}>
            {span.content}
          </span>
        ))}
      </span>
    );
  }
  const lightTokens = tokenizeCodeLine(code, fallbackLang);
  return (
    <span className="whitespace-pre px-2">
      <span className="select-none opacity-80">{marker}</span>
      {lightTokens.map((tok, idx) => (
        <span key={idx} className={SYNTAX_TONE_CLASSES[tok.tone]}>
          {tok.text}
        </span>
      ))}
    </span>
  );
}

function SplitCell({
  line,
  side,
  fallbackLang,
  tokenMap,
  renderNoteTrigger,
}: {
  readonly line: ParsedDiffLine | null;
  readonly side: "left" | "right";
  readonly fallbackLang: string;
  readonly tokenMap: ReadonlyMap<string, readonly ShikiSpan[]>;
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
        <CodeLineContent
          line={line}
          fallbackLang={fallbackLang}
          shikiSpans={tokenMap.get(line.id)}
        />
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
  fallbackLang,
  tokenMap,
  renderNoteTrigger,
  renderInlineComposer,
}: {
  readonly rows: readonly SplitDiffRow[];
  readonly fallbackLang: string;
  readonly tokenMap: ReadonlyMap<string, readonly ShikiSpan[]>;
  readonly renderNoteTrigger?: (line: ParsedDiffLine) => ReactNode;
  readonly renderInlineComposer?: (line: ParsedDiffLine) => ReactNode;
}) {
  return (
    <div
      data-diff-view-mode="split"
      className="solir-thin-scroll overflow-x-auto font-mono text-[11px] leading-5"
    >
      {rows.map((row) => {
        if (row.kind === "banner") {
          return (
            <div
              key={row.key}
              data-diff-line={row.line.kind}
              className={cn("flex min-w-full items-stretch px-2", LINE_STYLE_MAP[row.line.kind])}
            >
              <span className="whitespace-pre">{row.line.text}</span>
            </div>
          );
        }
        return (
          <div key={row.key}>
            <div className="flex min-w-[640px] divide-x divide-border/60">
              <SplitCell
                line={row.left}
                side="left"
                fallbackLang={fallbackLang}
                tokenMap={tokenMap}
                renderNoteTrigger={renderNoteTrigger}
              />
              <SplitCell
                line={row.right}
                side="right"
                fallbackLang={fallbackLang}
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

export interface PierreDiffRendererProps {
  readonly filePath: string;
  readonly patch: string;
  readonly viewMode: DiffViewMode;
  readonly emptyLabel: string;
  readonly renderNoteTrigger?: (line: ParsedDiffLine) => ReactNode;
  readonly renderInlineComposer?: (line: ParsedDiffLine) => ReactNode;
}

export function PierreDiffRenderer({
  filePath,
  patch,
  viewMode,
  emptyLabel,
  renderNoteTrigger,
  renderInlineComposer,
}: PierreDiffRendererProps) {
  const lines = parseUnifiedPatch(filePath, patch);
  const fallbackLang = resolveLightweightLang(filePath);
  const tokenMap = useShikiLineTokens(filePath, lines);

  if (lines.length === 0) {
    return <div className="px-3 py-2.5 text-xs text-muted-foreground">{emptyLabel}</div>;
  }

  if (viewMode === "split") {
    const splitRows = buildSplitDiffRows(lines);
    return (
      <SplitDiffBody
        rows={splitRows}
        fallbackLang={fallbackLang}
        tokenMap={tokenMap}
        renderNoteTrigger={renderNoteTrigger}
        renderInlineComposer={renderInlineComposer}
      />
    );
  }

  return (
    <div
      data-diff-view-mode="unified"
      className="solir-thin-scroll overflow-x-auto font-mono text-[11px] leading-5"
    >
      {lines.map((line) => (
        <div key={line.id}>
          <div
            data-diff-line={line.kind}
            className={cn("group flex min-w-max items-stretch", LINE_STYLE_MAP[line.kind])}
          >
            <span className={LINE_NUM_CLASS}>{formatDiffLineNumber(line.oldLine)}</span>
            <span className={LINE_NUM_CLASS}>{formatDiffLineNumber(line.newLine)}</span>
            <span className="flex w-6 shrink-0 select-none items-center justify-center border-r border-border/40">
              {renderNoteTrigger?.(line)}
            </span>
            <CodeLineContent
              line={line}
              fallbackLang={fallbackLang}
              shikiSpans={tokenMap.get(line.id)}
            />
          </div>
          {renderInlineComposer?.(line)}
        </div>
      ))}
    </div>
  );
}
