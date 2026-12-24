import { readTable, tableLimit, type Cell, type RecordRow, type TableData } from "./csvParser";
export type Address = { readonly row: number; readonly column: number };
export type TableOperation =
  | "addRow"
  | "deleteRow"
  | "addColumn"
  | "deleteColumn"
  | "sortUp"
  | "sortDown"
  | "duplicateRow"
  | "duplicateColumn";

export function columnName(index: number) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}
const empty: Cell = { raw: "", value: "" };
function cellText(value: string, delimiter: string) {
  if (value.includes(delimiter) || /["\r\n]/.test(value))
    return '"' + value.replaceAll('"', '""') + '"';
  return value;
}

export function printTable(data: TableData, records: readonly RecordRow[]) {
  if (countFields(records) > tableLimit.fields) return;
  const ending = data.records.at(-1)?.end ?? "";
  return (
    data.bom +
    records
      .map(({ cells, end }, i) => {
        const content = cells.map((c) => c.raw).join(data.delimiter);
        if (i < records.length - 1) return content + (end || data.newline);
        if (!content && !ending) return '""';
        return content + ending;
      })
      .join("")
  );
}
function countFields(records: readonly RecordRow[]) {
  return records.reduce((sum, row) => sum + row.cells.length, 0);
}
function replaceCells(
  row: RecordRow | undefined,
  column: number,
  values: readonly Cell[],
  delimiter: string
) {
  const cells = row?.cells.slice() ?? [];
  while (cells.length < column) cells.push(empty);
  for (const [i, cell] of values.entries()) {
    if (cells[column + i]?.value === cell.value) continue;
    cells[column + i] = { raw: cellText(cell.value, delimiter), value: cell.value };
  }
  return { cells, end: row?.end ?? "" };
}
export function tableChange(data: TableData, at: Address, value: string, paste = false) {
  const { row, column } = at;
  let values: readonly RecordRow[] = [{ cells: [{ raw: value, value }], end: "" }];
  if (paste) {
    const incoming = readTable(value, "\t");
    if (
      !incoming.valid ||
      incoming.width > tableLimit.pasteWidth ||
      incoming.width + column > tableLimit.columns
    )
      return;
    values = incoming.records;
  }
  if (!writableAt(data, at)) return;
  return replaceRecords(data, row, column, values);
}
function replaceRecords(
  data: TableData,
  row: number,
  column: number,
  values: readonly RecordRow[]
) {
  const records = data.records.slice();
  let fields = countFields(records);
  for (const [i, entry] of values.entries()) {
    const previous = records[row + i];
    fields += Math.max(0, column + entry.cells.length - (previous?.cells.length ?? 0));
    if (fields > tableLimit.fields) return;
    records[row + i] = replaceCells(previous, column, entry.cells, data.delimiter);
  }
  return printTable(data, records);
}
function columnsFor(row: RecordRow, op: TableOperation, index: number) {
  const cells = row.cells.slice();
  if (op === "deleteColumn") {
    cells.splice(index, 1);
    return cells;
  }
  if (cells.length <= index) return cells;
  const insert = (op === "duplicateColumn" && cells[index]) || empty;
  cells.splice(index + 1, 0, insert);
  return cells;
}
function sortRows(rows: RecordRow[], column: number, descending: boolean) {
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const header = rows.shift();
  const direction = (descending && -1) || 1;
  rows.sort(
    (a, b) => direction * order.compare(a.cells[column]?.value ?? "", b.cells[column]?.value ?? "")
  );
  if (header) rows.unshift(header);
}
export function tableStructure(data: TableData, at: Address, op: TableOperation) {
  if (!writableAt(data, at)) return;
  const { row, column } = at;
  const rows = data.records.slice();
  if (!rows.length) rows.push({ cells: [empty], end: "" });
  if (op === "sortUp" || op === "sortDown") {
    sortRows(rows, column, op === "sortDown");
    return printTable(data, rows);
  }
  if (op.endsWith("Column")) return changeColumns(data, rows, column, op);
  return changeRows(data, rows, row, op);
}
function changeRows(data: TableData, rows: RecordRow[], row: number, op: TableOperation) {
  if (op === "deleteRow") {
    if (rows.length === 1) return data.bom;
    rows.splice(row, 1);
    return printTable(data, rows);
  }
  const cells =
    (op === "duplicateRow" && rows[row]?.cells) || Array.from({ length: data.width }, () => empty);
  rows.splice(row + 1, 0, { cells, end: data.newline });
  return printTable(data, rows);
}
function changeColumns(data: TableData, rows: RecordRow[], column: number, op: TableOperation) {
  if (op === "deleteColumn" && data.width <= 1) return;
  if (op !== "deleteColumn" && data.width >= tableLimit.columns) return;
  return printTable(
    data,
    rows.map((r) => ({ cells: columnsFor(r, op, column), end: r.end }))
  );
}
function writableAt(data: TableData, { row, column }: Address) {
  return data.valid && row >= 0 && column >= 0 && row <= data.records.length && column < data.width;
}
