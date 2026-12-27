import type { OfficeDocument } from "@solir/protocol";
import type { FileDocument } from "./fileDocument";

const maximumCellChars = 2097152;
const maximumDocumentChars = 8388608;

type Values = readonly (readonly string[])[];

export function documentText(model: OfficeDocument) {
  return JSON.stringify(model.sections.map((section) => section.values.map((cell) => cell.text)));
}

function matchingRow(row: unknown, count: number | undefined): row is string[] {
  return (
    Array.isArray(row) &&
    row.length === count &&
    row.every((x) => typeof x === "string" && x.length <= maximumCellChars)
  );
}
export function documentValues(model: OfficeDocument, text: string): Values | undefined {
  if (!text || text.length > maximumDocumentChars) return;
  let values: unknown;
  try {
    values = JSON.parse(text);
  } catch {
    return;
  }
  if (!Array.isArray(values) || values.length !== model.sections.length) return;
  if (!values.every((v, i) => matchingRow(v, model.sections[i]?.values.length))) return;
  return values;
}

export function documentWrite(file: FileDocument, content: string, revision?: string) {
  if (!file.document) return { content };
  const before = documentValues(file.document, file.content ?? "");
  const after = documentValues(file.document, content);
  if (!before || !after || !revision || file.revision !== revision || file.draft !== content)
    return;
  const documentEdits = after.flatMap((fields, section) =>
    fields.flatMap((text, index) => {
      if (before[section]?.[index] === text) return [];
      return [{ section, index, text }];
    })
  );
  if (!documentEdits.length) return;
  if (
    documentEdits.some((edit) => file.document?.sections[edit.section]?.values[edit.index]?.locked)
  )
    return;
  return { documentEdits };
}

export function changeDocument(values: Values, section: number, index: number, text: string) {
  const next = values.slice();
  const row = values[section]?.slice();
  if (!row || row[index] === undefined) return;
  row[index] = text;
  next[section] = row;
  return JSON.stringify(next);
}
