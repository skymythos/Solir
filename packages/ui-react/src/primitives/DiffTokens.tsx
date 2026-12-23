import type { ReactNode } from "react";
import type { SyntaxToken } from "../lib/syntaxHighlight";
import { cn } from "../lib/utils";
import { CodeTokens } from "./CodeTokens";
import type { SearchHit } from "./findMatches";

type Span = SearchHit & { highlight: string; current?: boolean };
interface TokenProps {
  tokens: readonly SyntaxToken[];
  changes?: readonly SearchHit[];
  hits?: readonly SearchHit[];
  active?: SearchHit;
}

function hitsToSpans(hits: readonly SearchHit[], active?: SearchHit) {
  return hits.map((hit) => {
    let highlight = "bg-amber-300/45";
    if (hit === active) highlight = "bg-amber-400/75 outline-1 outline-amber-600";
    return { ...hit, highlight, current: hit === active };
  });
}

function splitTokens(tokens: readonly SyntaxToken[], marks: readonly Span[]) {
  let pos = 0;
  let markIndex = 0;
  const pieces: ReactNode[] = [];
  for (const token of tokens) {
    const end = pos + token.text.length;
    const start = pos;
    while (pos < end) {
      markIndex = nextRange(marks, markIndex, pos);
      const range = marks[markIndex];
      const part = tokenPart(pos, end, range);
      pieces.push(
        <span
          key={pos}
          data-current-hit={part.current}
          className={cn(token.className, part.highlight)}
        >
          {token.text.slice(pos - start, part.end - start)}
        </span>
      );
      pos = part.end;
    }
  }
  return pieces;
}

function nextRange(marks: readonly Span[], index: number, pos: number) {
  while ((marks[index]?.to ?? Infinity) <= pos) index++;
  return index;
}

function tokenPart(pos: number, end: number, range?: Span) {
  if (!range || range.from >= end) return { end, highlight: "" };
  if (range.from > pos) return { end: range.from, highlight: "" };
  return { end: Math.min(range.to, end), highlight: range.highlight, current: range.current };
}

export function DiffTokens({ tokens, changes, hits, active }: TokenProps) {
  if (hits?.length) return splitTokens(tokens, hitsToSpans(hits, active));
  if (!changes?.length) return <CodeTokens tokens={tokens} />;
  return splitTokens(
    tokens,
    changes.map((mark) => ({ ...mark, highlight: "bg-current/15 rounded-[2px]" }))
  );
}
