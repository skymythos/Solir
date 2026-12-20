export type TableAlign = "left" | "center" | "right";

export interface ParsedTableResult {
  readonly headers: readonly string[];
  readonly alignments: readonly TableAlign[];
  readonly rows: ReadonlyArray<readonly string[]>;
  readonly next: number;
}

const ALIGN_CELL_RE = /^:?-{3,}:?$/;
const FENCE_LINE_RE = /^`{3,}/;

function stripOuterPipes(rawLine: string): string {
  let trimmed = rawLine.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  return trimmed;
}

function scanBacktickRun(line: string, start: number): number {
  let end = start;
  while (line[end] === "`") end += 1;
  return end;
}

function lastBacktickRunPositions(line: string): Map<number, number> {
  const positions = new Map<number, number>();
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] !== "`") continue;
    const end = scanBacktickRun(line, i);
    positions.set(end - i, i);
    i = end - 1;
  }
  return positions;
}

function updateCodeDelimiter(
  activeLength: number,
  runLength: number,
  hasClosingRun: boolean
): number {
  if (activeLength === 0 && hasClosingRun) return runLength;
  if (activeLength === runLength) return 0;
  return activeLength;
}

function splitTableRow(rawLine: string): string[] {
  const trimmed = stripOuterPipes(rawLine);
  const lastRunPositions = lastBacktickRunPositions(trimmed);
  const cells: string[] = [];
  let current = "";
  let codeDelimiterLength = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i] ?? "";
    if (ch === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
      continue;
    }
    if (ch === "`") {
      const end = scanBacktickRun(trimmed, i);
      const runLength = end - i;
      const hasClosingRun = (lastRunPositions.get(runLength) ?? -1) > i;
      codeDelimiterLength = updateCodeDelimiter(codeDelimiterLength, runLength, hasClosingRun);
      current += trimmed.slice(i, end);
      i = end - 1;
      continue;
    }
    if (ch === "|" && codeDelimiterLength === 0) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function resolveAlignment(cell: string): TableAlign {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  return "left";
}

function parseTableAlignments(line: string | undefined): TableAlign[] | null {
  if (!line || !line.includes("-")) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0 || !cells.every((c) => ALIGN_CELL_RE.test(c))) return null;
  return cells.map(resolveAlignment);
}

export function isTableStart(lines: readonly string[], idx: number): boolean {
  const header = lines[idx];
  const sep = lines[idx + 1];
  if (!header || !header.includes("|")) return false;
  return parseTableAlignments(sep) !== null;
}

function padRowCells(cells: readonly string[], width: number): string[] {
  const out = cells.slice(0, width);
  while (out.length < width) out.push("");
  return out;
}

export function parseTableBlock(lines: readonly string[], start: number): ParsedTableResult {
  const headers = splitTableRow(lines[start] ?? "");
  const rawAligns = parseTableAlignments(lines[start + 1]) ?? [];
  const colCount = Math.max(headers.length, rawAligns.length);
  const alignments: TableAlign[] = Array.from(
    { length: colCount },
    (_, i) => rawAligns[i] ?? "left"
  );
  const rows: string[][] = [];
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (!trimmed || !line.includes("|") || FENCE_LINE_RE.test(trimmed)) break;
    rows.push(padRowCells(splitTableRow(line), colCount));
    i += 1;
  }
  return { headers: padRowCells(headers, colCount), alignments, rows, next: i };
}
