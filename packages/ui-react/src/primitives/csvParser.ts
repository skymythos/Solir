export const tableLimit = { columns: 16384, fields: 200000, pasteWidth: 256 } as const;
export interface DelimitedGrid {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly columnCount: number;
  readonly totalRows: number;
}
export type Cell = { readonly raw: string; readonly value: string };
export type RecordRow = { readonly cells: readonly Cell[]; readonly end: string };
export type TableData = {
  readonly bom: string;
  readonly records: readonly RecordRow[];
  readonly valid: boolean;
  readonly delimiter: string;
  readonly width: number;
  readonly newline: string;
};

function separator(ch: string | undefined, delimiter: string) {
  return ch === undefined || ch === delimiter || ch === "\r" || ch === "\n";
}
function readField(text: string, start: number, delimiter: string) {
  if (text[start] !== '"') {
    let idx = start;
    while (!separator(text[idx], delimiter)) idx++;
    const raw = text.slice(start, idx);
    return { raw, value: raw, valid: !raw.includes('"') };
  }
  let next = start + 1;
  while (next < text.length) {
    const stop = text.indexOf('"', next);
    if (stop < 0) break;
    if (text[stop + 1] === '"') {
      next = stop + 2;
      continue;
    }
    if (!separator(text[stop + 1], delimiter)) break;
    const raw = text.slice(start, stop + 1);
    return { raw, value: raw.slice(1, -1).replaceAll('""', '"'), valid: true };
  }
  const raw = text.slice(start);
  return { raw, value: raw, valid: false };
}
function tableBom(text: string) {
  if (text.startsWith("\uFEFF")) return "\uFEFF";
  return "";
}
function record(text: string, start: number, delimiter: string) {
  let idx = start;
  let valid = true;
  const cells: Cell[] = [];
  for (;;) {
    const field = readField(text, idx, delimiter);
    idx += field.raw.length;
    cells.push(field);
    if (!field.valid) valid = false;
    if (text[idx] !== delimiter || cells.length > tableLimit.columns) break;
    idx++;
  }
  let end = text.slice(idx, idx + 1);
  if (text.startsWith("\r\n", idx)) end = "\r\n";
  return { cells, end, next: idx + end.length, valid };
}

export function readTable(text: string, delimiter: string): TableData {
  if (delimiter !== "," && delimiter !== "\t") throw new Error("Unsupported table delimiter");
  const bom = tableBom(text);
  const records: RecordRow[] = [];
  let width = 1,
    valid = true,
    fields = 0;
  for (let idx = bom.length; idx < text.length;) {
    const row = record(text, idx, delimiter);
    width = Math.max(width, row.cells.length);
    fields += row.cells.length;
    if (fields > tableLimit.fields || width > tableLimit.columns) {
      valid = false;
      width = tableLimit.columns + 1;
      break;
    }
    records.push(row);
    idx = row.next;
    if (!row.valid) valid = false;
  }
  return { bom, records, delimiter, width, valid, newline: records[0]?.end || "\n" };
}
export function parseDelimitedGrid(text: string, delimiter = ","): DelimitedGrid {
  const { width, records } = readTable(text, delimiter);
  const rows = records.map((row) => row.cells.map((cell) => cell.value));
  const headers = rows.shift() ?? [];
  if (records.length && width <= tableLimit.columns)
    while (headers.length < width) headers.push("");
  return {
    headers,
    rows,
    columnCount: (width > tableLimit.columns && width) || headers.length,
    totalRows: rows.length,
  };
}
