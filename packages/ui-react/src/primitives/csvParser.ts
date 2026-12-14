export interface DelimitedGrid {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly columnCount: number;
  readonly totalRows: number;
}

interface ParserCursor {
  rows: string[][];
  row: string[];
  cell: string;
  inQuotes: boolean;
}

function flushRow(cursor: ParserCursor) {
  cursor.row.push(cursor.cell);
  cursor.cell = "";
  const isTrailingBlank = cursor.row.length === 1 && cursor.row[0] === "";
  if (!isTrailingBlank) {
    cursor.rows.push(cursor.row);
  }
  cursor.row = [];
}

function stepQuotedChar(text: string, idx: number, cursor: ParserCursor): number {
  const ch = text[idx] ?? "";
  if (ch !== '"') {
    cursor.cell += ch;
    return idx + 1;
  }
  if (text[idx + 1] === '"') {
    cursor.cell += '"';
    return idx + 2;
  }
  cursor.inQuotes = false;
  return idx + 1;
}

function stepUnquotedChar(
  text: string,
  idx: number,
  delimiter: string,
  cursor: ParserCursor
): number {
  const ch = text[idx] ?? "";
  if (ch === '"' && cursor.cell.length === 0) {
    cursor.inQuotes = true;
    return idx + 1;
  }
  if (ch === delimiter) {
    cursor.row.push(cursor.cell);
    cursor.cell = "";
    return idx + 1;
  }
  if (ch === "\r") {
    flushRow(cursor);
    if (text[idx + 1] === "\n") return idx + 2;
    return idx + 1;
  }
  if (ch === "\n") {
    flushRow(cursor);
    return idx + 1;
  }
  cursor.cell += ch;
  return idx + 1;
}

function normalizeRowWidth(row: readonly string[], width: number): readonly string[] {
  if (row.length >= width) return row;
  const padded = [...row];
  while (padded.length < width) padded.push("");
  return padded;
}

function computeMaxColumnWidth(rows: readonly (readonly string[])[]): number {
  let width = 0;
  for (const row of rows) {
    if (row.length > width) width = row.length;
  }
  return width;
}

export function parseDelimitedGrid(text: string, delimiter = ","): DelimitedGrid {
  const cleaned = text.replace(/^\uFEFF/, "");
  if (!cleaned.trim()) {
    return { headers: [], rows: [], columnCount: 0, totalRows: 0 };
  }
  const cursor: ParserCursor = { rows: [], row: [], cell: "", inQuotes: false };
  let idx = 0;
  while (idx < cleaned.length) {
    if (cursor.inQuotes) {
      idx = stepQuotedChar(cleaned, idx, cursor);
      continue;
    }
    idx = stepUnquotedChar(cleaned, idx, delimiter, cursor);
  }
  if (cursor.cell.length > 0 || cursor.row.length > 0) flushRow(cursor);
  if (cursor.rows.length === 0) {
    return { headers: [], rows: [], columnCount: 0, totalRows: 0 };
  }
  const width = computeMaxColumnWidth(cursor.rows);
  const headers = normalizeRowWidth(cursor.rows[0] ?? [], width);
  const rows = cursor.rows.slice(1).map((r) => normalizeRowWidth(r, width));
  return { headers, rows, columnCount: width, totalRows: rows.length };
}
