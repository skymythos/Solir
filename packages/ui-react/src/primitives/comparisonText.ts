import { incompletePatch } from "./diffPatch";
import { editorText } from "./editorSource";

const maximumTextLength = 524288;
const maximumPatchLength = 1048576;

interface Section {
  oldStart: number;
  nextStart: number;
  removed: string[];
  inserted: string[];
  oldCount: number;
  count: number;
}

function header(line: string): Section | undefined {
  const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
  if (!match) return;
  const oldCount = Number(match[2] ?? 1);
  const count = Number(match[4] ?? 1);
  return {
    oldStart: Number(match[1]) - Number(oldCount > 0),
    nextStart: Number(match[3]) - Number(count > 0),
    oldCount,
    count,
    removed: [],
    inserted: [],
  };
}

function sectionContent(section: Section, code: string, ends: boolean) {
  let value = code.slice(1);
  if (ends) value += "\n";
  if (code[0] === " " || code[0] === "-") section.removed.push(value);
  if (code[0] === " " || code[0] === "+") section.inserted.push(value);
}

function parseSections(patch: string) {
  const sections: Section[] = [];
  const rows = patch.split(/\r?\n/);
  for (const [idx, row] of rows.entries()) {
    const start = header(row);
    if (row.startsWith("@@") && !start) return [];
    if (start) {
      sections.push(start);
      continue;
    }
    const section = sections.at(-1);
    if (!section || !row || row.startsWith("\\ No newline")) continue;
    if (!/^[ +-]/.test(row)) return [];
    sectionContent(section, row, !rows[idx + 1]?.startsWith("\\ No newline"));
  }
  return sections;
}

function compatible(part: Section, lines: string[], cursor: number) {
  if (part.oldCount !== part.removed.length || part.count !== part.inserted.length) return false;
  if (part.nextStart < cursor || part.nextStart > lines.length) return false;
  return part.inserted.every((line, i) => lines[part.nextStart + i] === line);
}

function tooLarge(current: string, patch = "") {
  return current.length > maximumTextLength || patch.length > maximumPatchLength;
}
export function comparisonText(
  current: string,
  patch: string | undefined
): { original?: string; error?: "viewer.compareLarge" | "viewer.compareMissing" } {
  if (tooLarge(current, patch)) return { error: "viewer.compareLarge" } as const;
  const mismatch = { error: "viewer.compareMissing" } as const;
  if (patch === undefined) return { original: editorText(current) };
  if (incompletePatch(patch)) return mismatch;
  const sections = parseSections(patch);
  if (!sections.length) return mismatch;
  const lines = editorText(current).match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let cursor = 0;
  let previous = 0;
  const result: string[] = [];
  for (const section of sections) {
    if (!compatible(section, lines, cursor)) return mismatch;
    if (previous + (section.nextStart - cursor) !== section.oldStart) return mismatch;
    result.push(lines.slice(cursor, section.nextStart).join(""), section.removed.join(""));
    cursor = section.nextStart + section.count;
    previous = section.oldStart + section.oldCount;
  }
  result.push(lines.slice(cursor).join(""));
  return { original: result.join("") };
}
