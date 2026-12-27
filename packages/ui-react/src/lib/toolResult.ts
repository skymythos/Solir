import { toolDisplayBytes, formatToolContent } from "./formatToolContent";

const maximumColumns = 12;
const maximumRows = 100;

type Cell = string | number | boolean | null;
type Row = Record<string, Cell>;
function simpleRow(value: unknown): value is Row {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const fields = Object.values(value);
  return (
    fields.length > 0 &&
    fields.length <= maximumColumns &&
    fields.every((x) => x === null || ["string", "boolean", "number"].includes(typeof x))
  );
}
function validRows(list: unknown): list is readonly Row[] {
  return Array.isArray(list) && list.length > 0 && list.every(simpleRow);
}
function records(value: unknown): readonly Row[] | undefined {
  if (validRows(value)) return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const { rows, items, results } = value as Record<string, unknown>;
  const list = rows ?? items ?? results;
  if (validRows(list)) return list;
}
export function toolTable(output: string) {
  if (output.length > toolDisplayBytes) return;
  const start = output.lastIndexOf("\n\n");
  let value = output;
  if (start >= 0) value = output.slice(start + 2);
  if (!/^\s*[[{]/u.test(value)) return;
  try {
    const rows = records(JSON.parse(value));
    if (!rows) return;
    const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
    if (columns.length > maximumColumns) return;
    return {
      prefix: output.slice(0, output.length - value.length).trim(),
      columns,
      rows: rows.slice(0, maximumRows),
      truncated: rows.length > maximumRows,
    };
  } catch {
    return;
  }
}
export function toolResult(text: string) {
  const parts = formatToolContent(text);
  const input = parts.args ?? "";
  const output = parts.output ?? parts.raw ?? "";
  const cut = "... [output truncated for inline display]";
  return {
    input,
    inputCut: input === "[input truncated]",
    output: output.replace(/\n\.\.\. \[output truncated for inline display\]$/u, ""),
    outputCut: output.endsWith(cut),
  };
}
export function tableCell(row: Row, name: string) {
  if (!Object.hasOwn(row, name)) return "";
  return String(row[name]);
}
