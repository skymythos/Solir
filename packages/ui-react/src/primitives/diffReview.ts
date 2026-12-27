import type { ReviewContext } from "@solir/stave";
import { expandContext } from "./diffContext";
import type { DiffFileSummary } from "@solir/protocol";
import {
  incompletePatch,
  isAnnotatableDiffLine,
  parseUnifiedPatch,
  stripDiffPrefix,
  type ParsedDiffLine,
  type SplitDiffRow,
} from "./diffPatch";
import {
  createTextMatcher,
  type TextMatcher,
  MATCH_LIMIT,
  type SearchFlags,
  type SearchHit,
  type SearchResult,
} from "./findMatches";

const maximumInlineChars = 640;

const header = /^(?:diff --git |index |[+]{3} |--- )/;
const importDeclaration =
  /^\s*(?:import\s|from\s+\S+\s+import\s|#\s*include\s*[<"]|use\s+[\w:]+|require\(|(?:const|let|var)\s+.*?=\s*require\()/;
export function reviewLines(
  filePath: string,
  patch: string,
  hideImports = false,
  context?: ReviewContext | true
) {
  let lines = parseUnifiedPatch(filePath, patch);
  if (context && !incompletePatch(patch)) lines = expandContext(filePath, lines, context);
  const hasHunk = lines.some((line) => line.kind === "hunk");
  return lines.filter((line) => {
    if (hasHunk && line.kind === "meta" && header.test(line.text)) return false;
    return (
      !hideImports ||
      !isAnnotatableDiffLine(line) ||
      !importDeclaration.test(stripDiffPrefix(line).code)
    );
  });
}

export type DiffHit = SearchHit & { id: string; path: string };
export type ReviewMatches = SearchResult & {
  hits: readonly DiffHit[];
  byLine: ReadonlyMap<string, readonly DiffHit[]>;
};
function matchFile(
  path: string,
  lines: readonly ParsedDiffLine[],
  match: TextMatcher,
  limit: number
) {
  const hits: DiffHit[] = [];
  const byLine = new Map<string, readonly DiffHit[]>();
  for (const line of lines) {
    if (!isAnnotatableDiffLine(line)) continue;
    const found = match(stripDiffPrefix(line).code, limit - hits.length);
    if (!found.hits.length) continue;
    const items = found.hits.map((hit) => ({ ...hit, id: line.id, path }));
    byLine.set(line.id, items);
    hits.push(...items);
    if (hits.length >= limit) break;
  }
  return { hits, byLine };
}
export function matchReview(
  files: readonly DiffFileSummary[],
  flags: SearchFlags,
  hideImports = false,
  context?: ReadonlyMap<string, ReviewContext>
): ReviewMatches {
  const hits: DiffHit[] = [];
  const byLine = new Map<string, readonly DiffHit[]>();
  if (!flags.query || flags.regex) return { hits, byLine };
  const match = createTextMatcher(flags);
  for (const file of files) {
    const lines = reviewLines(file.path, file.patch, hideImports, context?.get(file.path));
    const result = matchFile(file.path, lines, match, MATCH_LIMIT - hits.length);
    for (const [id, items] of result.byLine) byLine.set(id, items);
    hits.push(...result.hits);
    if (hits.length >= MATCH_LIMIT) return { hits, byLine, clipped: true };
  }
  return { hits, byLine };
}

function words(text: string) {
  return [...text.matchAll(/[\p{L}\p{N}_]+|\s+|./gu)].map((match) => ({
    text: match[0],
    from: match.index,
    to: match.index + match[0].length,
  }));
}

type Words = ReturnType<typeof words>;
function alignment(a: Words, b: Words) {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const offset = i * width + j;
      const keep = Number(a[i]?.text === b[j]?.text);
      table[offset] = Math.max(
        table[offset + width] ?? 0,
        table[offset + 1] ?? 0,
        (table[offset + width + 1] ?? 0) + keep
      );
    }
  }

  return { table, width };
}

function shouldDelete(table: Uint16Array, offset: number, width: number) {
  return (table[offset + width] ?? 0) >= (table[offset + 1] ?? 0);
}

function markChanges(left: string, right: string) {
  const a = words(left),
    b = words(right);
  const { table, width } = alignment(a, b);
  const removed: SearchHit[] = [],
    added: SearchHit[] = [];
  let i = 0,
    j = 0;
  while (i < a.length || j < b.length) {
    const offset = i * width + j;
    const x = a[i],
      y = b[j];
    if (x && x.text === y?.text) {
      i++;
      j++;
      continue;
    }
    if (x && (!y || shouldDelete(table, offset, width))) {
      removed.push(x);
      i++;
      continue;
    }
    added.push(b[j]!);
    j++;
  }
  return { removed, added };
}

export function wordRanges(rows: readonly SplitDiffRow[]) {
  const marks = new Map<string, readonly SearchHit[]>();
  for (const row of rows) {
    if (row.kind === "banner" || row.left?.kind !== "del" || row.right?.kind !== "add") continue;
    if (row.left.text.length + row.right.text.length > maximumInlineChars) continue;
    const { removed, added } = markChanges(row.left.text.slice(1), row.right.text.slice(1));
    marks.set(row.left.id, removed);
    marks.set(row.right.id, added);
  }
  return marks;
}

function regularPatch(patch: string) {
  return (
    !incompletePatch(patch) &&
    !patch.includes("\nold mode ") &&
    patch.includes("\n--- a/") &&
    patch.includes("\n+++ b/")
  );
}

export function hunkPatches(file: DiffFileSummary) {
  const parts = new Map<string, string>();
  if (!regularPatch(file.patch)) return parts;
  const lines = file.patch.split("\n");
  const first = lines.findIndex((line) => line.startsWith("@@ "));
  if (first < 0) return parts;
  const lead = lines.slice(0, first).join("\n") + "\n";
  let start = first;
  for (let i = first + 1; i <= lines.length; i++) {
    if (i < lines.length && !lines[i]?.startsWith("@@ ")) continue;
    let patch = lead + lines.slice(start, i).join("\n");
    if (!patch.endsWith("\n")) patch += "\n";
    parts.set(file.path + ":" + start, patch);
    start = i;
  }
  return parts;
}

export function applyCommand(files: readonly DiffFileSummary[]) {
  if (
    !files.length ||
    files.some((file) => !file.patch.startsWith("diff --git ") || incompletePatch(file.patch))
  )
    return "";
  const content = files.map((file) => file.patch.replace(/\n?$/, "\n")).join("");
  const rows = new Set(content.split("\n"));
  let end = "SOLIR_PATCH";
  let sequence = 0;
  while (rows.has(end)) end = "SOLIR_PATCH_" + ++sequence;
  return "git apply - <<'" + end + "'\n" + content + end;
}

export function previewLines(lines: readonly ParsedDiffLine[], exclude: "add" | "del") {
  return lines
    .filter((line) => isAnnotatableDiffLine(line) && line.kind !== exclude)
    .map((line) => stripDiffPrefix(line).code)
    .join("\n");
}
