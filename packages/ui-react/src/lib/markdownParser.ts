import { isTableStart, parseTableBlock, type TableAlign } from "./markdownTable";

const maximumListDepth = 2;

export type { TableAlign } from "./markdownTable";

export type DiagramFenceKind = "mermaid" | "svg";

const DIAGRAM_FENCE_KINDS: Readonly<Record<string, DiagramFenceKind>> = {
  mermaid: "mermaid",
  mmd: "mermaid",
  svg: "svg",
};

export function parseDiagramFenceKind(lang: string): DiagramFenceKind | null {
  const normalized = lang.trim().toLowerCase();
  return DIAGRAM_FENCE_KINDS[normalized] ?? null;
}

export interface MarkdownListItem {
  readonly text: string;
  readonly checked?: boolean;
  readonly indent?: number;
}

export type MarkdownBlock =
  | {
      readonly type: "code";
      readonly lang: string;
      readonly code: string;
      readonly closed: boolean;
    }
  | {
      readonly type: "table";
      readonly headers: readonly string[];
      readonly alignments: readonly TableAlign[];
      readonly rows: ReadonlyArray<readonly string[]>;
    }
  | { readonly type: "heading"; readonly level: number; readonly text: string }
  | {
      readonly type: "list";
      readonly ordered: boolean;
      readonly items: readonly MarkdownListItem[];
    }
  | { readonly type: "quote"; readonly lines: readonly string[] }
  | { readonly type: "hr" }
  | { readonly type: "paragraph"; readonly text: string };

const HEADING_RE = /^(#{1,6})\s+(.+)$/;
const HR_RE = /^(-{3,}|\*{3,}|_{3,})$/;
const ORDERED_RE = /^\s*\d+\.\s+(.*)$/;
const UNORDERED_RE = /^\s*[-*+]\s+(.*)$/;
const TASK_RE = /^\[([ xX])\]\s+(.*)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const FENCE_OPEN_RE = /^(`{3,})(.*)$/;

function consumeTable(
  lines: readonly string[],
  start: number
): { block: MarkdownBlock; next: number } {
  const parsed = parseTableBlock(lines, start);
  return {
    block: {
      type: "table",
      headers: parsed.headers,
      alignments: parsed.alignments,
      rows: parsed.rows,
    },
    next: parsed.next,
  };
}

function isFenceClose(trimmed: string, fenceLen: number): boolean {
  if (!trimmed.startsWith("`".repeat(fenceLen))) return false;
  return /^`+\s*$/.test(trimmed);
}

function consumeCodeFence(
  lines: readonly string[],
  start: number,
  lang: string,
  fenceLen: number
): { block: MarkdownBlock; next: number } {
  const body: string[] = [];
  let i = start + 1;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (isFenceClose(line.trim(), fenceLen)) {
      return { block: { type: "code", lang, code: body.join("\n"), closed: true }, next: i + 1 };
    }
    body.push(line);
    i += 1;
  }
  return { block: { type: "code", lang, code: body.join("\n"), closed: false }, next: i };
}

function measureIndentLevel(rawLine: string): number {
  const match = /^(\s*)/.exec(rawLine);
  const spaces = match?.[1]?.length ?? 0;
  return Math.min(Math.floor(spaces / 2), maximumListDepth);
}

function parseListItem(text: string, ordered: boolean, indent: number): MarkdownListItem {
  if (ordered) return { text, indent };
  const taskMatch = TASK_RE.exec(text);
  if (!taskMatch) return { text, indent };
  return { text: taskMatch[2] ?? "", checked: (taskMatch[1] ?? "").toLowerCase() === "x", indent };
}

function isIndentedContinuation(line: string, lines: readonly string[], idx: number): boolean {
  if (!/^\s{2,}\S/.test(line)) return false;
  return !isBlockBoundary(lines, idx);
}

function consumeList(
  lines: readonly string[],
  start: number,
  ordered: boolean
): { block: MarkdownBlock; next: number } {
  let pattern = UNORDERED_RE;
  if (ordered) pattern = ORDERED_RE;
  const items: MarkdownListItem[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const match = pattern.exec(line);
    if (match) {
      items.push(parseListItem(match[1] ?? "", ordered, measureIndentLevel(line)));
      i += 1;
      continue;
    }
    if (items.length > 0 && isIndentedContinuation(line, lines, i)) {
      const prev = items[items.length - 1]!;
      items[items.length - 1] = { ...prev, text: `${prev.text} ${line.trim()}` };
      i += 1;
      continue;
    }
    break;
  }
  return { block: { type: "list", ordered, items }, next: i };
}

function consumeQuote(
  lines: readonly string[],
  start: number
): { block: MarkdownBlock; next: number } {
  const quoted: string[] = [];
  let i = start;
  while (i < lines.length) {
    const match = QUOTE_RE.exec(lines[i] ?? "");
    if (!match) break;
    quoted.push(match[1] ?? "");
    i += 1;
  }
  return { block: { type: "quote", lines: quoted }, next: i };
}

function isBlockBoundary(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  if (!trimmed) return true;
  if (FENCE_OPEN_RE.test(trimmed) || HEADING_RE.test(trimmed) || HR_RE.test(trimmed)) return true;
  if (QUOTE_RE.test(line) || ORDERED_RE.test(line) || UNORDERED_RE.test(line)) return true;
  return isTableStart(lines, idx);
}

function consumeParagraph(
  lines: readonly string[],
  start: number
): { block: MarkdownBlock; next: number } {
  const chunk: string[] = [lines[start] ?? ""];
  let i = start + 1;
  while (i < lines.length && !isBlockBoundary(lines, i)) {
    chunk.push(lines[i] ?? "");
    i += 1;
  }
  return { block: { type: "paragraph", text: chunk.join("\n") }, next: i };
}

function parseSimpleLineBlock(
  trimmed: string,
  idx: number
): { block: MarkdownBlock; next: number } | null {
  const heading = HEADING_RE.exec(trimmed);
  if (heading?.[1] && heading[2]) {
    return {
      block: { type: "heading", level: heading[1].length, text: heading[2] },
      next: idx + 1,
    };
  }
  if (HR_RE.test(trimmed)) return { block: { type: "hr" }, next: idx + 1 };
  return null;
}

function parseContainerBlock(
  lines: readonly string[],
  idx: number,
  line: string
): { block: MarkdownBlock; next: number } | null {
  if (QUOTE_RE.test(line)) return consumeQuote(lines, idx);
  if (ORDERED_RE.test(line)) return consumeList(lines, idx, true);
  if (UNORDERED_RE.test(line)) return consumeList(lines, idx, false);
  return null;
}

function parseBlockAt(
  lines: readonly string[],
  idx: number
): { block: MarkdownBlock; next: number } {
  const line = lines[idx] ?? "";
  const trimmed = line.trim();
  const fence = FENCE_OPEN_RE.exec(trimmed);
  if (fence?.[1]) {
    const info = (fence[2] ?? "").trim().split(/\s+/)[0] ?? "";
    return consumeCodeFence(lines, idx, info, fence[1].length);
  }
  if (isTableStart(lines, idx)) return consumeTable(lines, idx);
  return (
    parseSimpleLineBlock(trimmed, idx) ??
    parseContainerBlock(lines, idx, line) ??
    consumeParagraph(lines, idx)
  );
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!(lines[i] ?? "").trim()) {
      i += 1;
      continue;
    }
    const parsed = parseBlockAt(lines, i);
    blocks.push(parsed.block);
    i = parsed.next;
  }
  return blocks;
}
