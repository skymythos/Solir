export type DiffLineKind = "hunk" | "add" | "del" | "meta" | "ctx";
export type DiffViewMode = "unified" | "split";

export interface ReviewGap {
  readonly index: number;
  readonly position: "first" | "middle" | "last";
  readonly count?: number;
  readonly state?: "loading" | "failed" | "stale";
}

export interface ParsedDiffLine {
  readonly gap?: ReviewGap;
  readonly id: string;
  readonly kind: DiffLineKind;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

export type SplitDiffRow =
  | { readonly kind: "banner"; readonly key: string; readonly line: ParsedDiffLine }
  | {
      readonly kind: "pair";
      readonly key: string;
      readonly left: ParsedDiffLine | null;
      readonly right: ParsedDiffLine | null;
    };

export function incompletePatch(patch: string) {
  return (
    patch.endsWith("\n... (truncated)") ||
    patch.includes("\nBinary files ") ||
    patch.includes("\nGIT binary patch\n")
  );
}

const ANNOTATABLE_KINDS: ReadonlySet<DiffLineKind> = new Set(["add", "del", "ctx"]);
const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function classifyDiffLine(raw: string, inHunk: boolean): DiffLineKind {
  if (raw.startsWith("\\ No newline") || raw === "... (truncated)") return "meta";
  if (raw.startsWith("@@")) return "hunk";
  if (
    !inHunk &&
    /^(?:[+]{3} |--- |diff --git |index |(?:new|old|deleted) (?:file )?mode |(?:dis)?similarity index |(?:rename|copy) (?:from|to) |Binary files )/.test(
      raw
    )
  )
    return "meta";
  if (raw.startsWith("+")) return "add";
  if (raw.startsWith("-")) return "del";
  return "ctx";
}

function parseHunkStart(line: string, fallbackOld: number, fallbackNew: number) {
  const m = HUNK_HEADER_RE.exec(line);
  if (!m) return { oldNum: fallbackOld, newNum: fallbackNew };
  return { oldNum: Number(m[1]), newNum: Number(m[2]) };
}

export function isAnnotatableDiffLine(line: ParsedDiffLine): boolean {
  return ANNOTATABLE_KINDS.has(line.kind);
}

export function resolveDiffLineNumber(line: ParsedDiffLine): number | null {
  if (line.newLine !== null && line.newLine > 0) return line.newLine;
  if (line.oldLine !== null && line.oldLine > 0) return line.oldLine;
  return null;
}

export function formatDiffLineNumber(num: number | null): string {
  if (num === null || num <= 0) return "";
  return String(num);
}

export function stripDiffPrefix(line: ParsedDiffLine): {
  readonly marker: string;
  readonly code: string;
} {
  if (line.kind === "add" || line.kind === "del") {
    return { marker: line.text.slice(0, 1), code: line.text.slice(1) };
  }
  if (line.kind === "ctx" && line.text.startsWith(" ")) {
    return { marker: " ", code: line.text.slice(1) };
  }
  return { marker: "", code: line.text };
}

export function parseUnifiedPatch(filePath: string, patch: string): readonly ParsedDiffLine[] {
  if (!patch.trim()) return [];
  const out: ParsedDiffLine[] = [];
  let oldNum = 0;
  let newNum = 0;
  let inHunk = false;
  const rows = patch.split(/\r?\n/);
  if (rows.at(-1) === "") rows.pop();
  for (const [idx, line] of rows.entries()) {
    const id = `${filePath}:${idx}`;
    const kind = classifyDiffLine(line, inHunk);
    if (kind === "hunk") {
      inHunk = true;
      const next = parseHunkStart(line, oldNum, newNum);
      oldNum = next.oldNum;
      newNum = next.newNum;
    }
    if (kind === "hunk" || kind === "meta") {
      out.push({ id, kind, oldLine: null, newLine: null, text: line });
      continue;
    }
    if (kind === "add") {
      out.push({ id, kind, oldLine: null, newLine: newNum, text: line });
      newNum += 1;
      continue;
    }
    if (kind === "del") {
      out.push({ id, kind, oldLine: oldNum, newLine: null, text: line });
      oldNum += 1;
      continue;
    }
    out.push({ id, kind, oldLine: oldNum, newLine: newNum, text: line });
    oldNum += 1;
    newNum += 1;
  }
  return out;
}

function flushChangeBuffers(rows: SplitDiffRow[], dels: ParsedDiffLine[], adds: ParsedDiffLine[]) {
  const count = Math.max(dels.length, adds.length);
  for (let i = 0; i < count; i += 1) {
    const left = dels[i] ?? null;
    const right = adds[i] ?? null;
    const key = `${left?.id ?? "none"}::${right?.id ?? "none"}`;
    rows.push({ kind: "pair", key, left, right });
  }
  dels.length = 0;
  adds.length = 0;
}

export function buildSplitDiffRows(lines: readonly ParsedDiffLine[]): readonly SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  const pendingDels: ParsedDiffLine[] = [];
  const pendingAdds: ParsedDiffLine[] = [];

  for (const line of lines) {
    if (line.kind === "del") {
      pendingDels.push(line);
      continue;
    }
    if (line.kind === "add") {
      pendingAdds.push(line);
      continue;
    }
    flushChangeBuffers(rows, pendingDels, pendingAdds);
    if (line.kind === "hunk" || line.kind === "meta") {
      rows.push({ kind: "banner", key: line.id, line });
      continue;
    }
    rows.push({ kind: "pair", key: line.id, left: line, right: line });
  }
  flushChangeBuffers(rows, pendingDels, pendingAdds);
  return rows;
}
