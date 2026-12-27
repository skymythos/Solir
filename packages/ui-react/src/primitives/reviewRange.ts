import { reviewLimits } from "@solir/stave";
import type { ReviewAnchor } from "@solir/stave";
import type { ParsedDiffLine } from "./diffPatch";

type Side = "old" | "new";
export interface ReviewRange {
  readonly target: ReviewAnchor;
  readonly ids: ReadonlySet<string>;
  readonly first: string;
  readonly last: string;
}

function numberOn(side: Side, line: ParsedDiffLine) {
  if (side === "old") return line.oldLine;
  return line.newLine;
}

function commonSide(first: ParsedDiffLine, last: ParsedDiffLine): Side | undefined {
  if (first.newLine && last.newLine) return "new";
  if (first.oldLine && last.oldLine) return "old";
}

export function indexReviewLines(filePath: string, lines: readonly ParsedDiffLine[]) {
  const byId = new Map<string, ParsedDiffLine>();
  const sides = { old: new Map<number, ParsedDiffLine>(), new: new Map<number, ParsedDiffLine>() };
  for (const line of lines) {
    byId.set(line.id, line);
    if (line.oldLine) sides.old.set(line.oldLine, line);
    if (line.newLine) sides.new.set(line.newLine, line);
  }

  function span(side: Side, from: number, to: number): ReviewRange | undefined {
    const lineStart = Math.min(from, to);
    const lineNumber = Math.max(from, to);
    if (
      !Number.isSafeInteger(lineStart) ||
      !Number.isSafeInteger(lineNumber) ||
      lineNumber - lineStart >= reviewLimits.rangeLines
    )
      return;
    const rows: ParsedDiffLine[] = [];
    for (let n = lineStart; n <= lineNumber; n += 1) {
      const line = sides[side].get(n);
      if (!line) return;
      rows.push(line);
    }
    const lineText = rows.map((row) => row.text).join("\n");
    return {
      target: { filePath, side, lineStart, lineNumber, lineText },
      ids: new Set(rows.map((row) => row.id)),
      first: rows[0]!.id,
      last: rows[rows.length - 1]!.id,
    };
  }
  function between(from: string, to: string = from, force?: Side) {
    const start = byId.get(from);
    const end = byId.get(to);
    if (!start || !end) return;
    const side = force ?? commonSide(start, end);
    if (!side) return;
    const a = numberOn(side, start);
    const b = numberOn(side, end);
    if (a && b) return span(side, a, b);
  }
  function locate(anchor?: ReviewAnchor) {
    if (!anchor?.lineNumber || filePath !== anchor.filePath) return;
    const from = anchor.lineStart ?? anchor.lineNumber;
    let side = anchor.side;
    if (!side && anchor.lineText.startsWith("-")) side = "old";
    const range = span(side ?? "new", from, anchor.lineNumber);
    if (range?.target.lineText === anchor.lineText) return range;
  }
  return { between, locate };
}
