import type { ReviewContext } from "@solir/stave";
import type { ParsedDiffLine, ReviewGap } from "./diffPatch";

const contextLines = 3;

type Row = ParsedDiffLine;
type Edge = { old: number; next: number };
type Gap = ReviewGap & { from: Edge; at: number; raw?: readonly string[] };
type Section = { edge: Edge; end: Edge; line: Row; body: Row[] };
const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function range(line: Row): Section | undefined {
  const match = hunk.exec(line.text);
  if (!match) return;
  const before = Number(match[2] ?? 1);
  const after = Number(match[4] ?? 1);
  const old = Number(match[1]) - Number(before > 0);
  const next = Number(match[3]) - Number(after > 0);
  return { edge: { old, next }, end: { old: old + before, next: next + after }, line, body: [] };
}

function sections(lines: readonly Row[]) {
  const prefix: Row[] = [];
  const groups: Section[] = [];
  let current: Section | undefined;
  for (const line of lines) {
    if (line.kind !== "hunk") {
      (current?.body ?? prefix).push(line);
      continue;
    }
    current = range(line);
    if (!current) return;
    groups.push(current);
  }
  return { prefix, groups };
}

function fullRows(patch: string, lines: readonly Row[]) {
  const rows = patch.split(/\r?\n/);
  if (rows.at(-1) === "") rows.pop();
  const index = lines.find((line) => line.kind === "meta" && line.text.startsWith("index "));
  const first = rows.findIndex((line) => hunk.test(line));
  if (first < 0 || (index && !rows.includes(index.text))) return;
  if (!/^@@ -1(?:,\d+)? \+1(?:,\d+)? @@/.test(rows[first]!)) return;
  return rows.slice(first + 1);
}

function missingNewline(raw: readonly string[]) {
  return raw.at(-1)?.startsWith("\\ No newline") ?? false;
}

function gapsFor(groups: readonly Section[], raw?: readonly string[]) {
  const gaps: Gap[] = [];
  let from: Edge = { old: 0, next: 0 };
  let at = 0;
  for (const [index, group] of groups.entries()) {
    const count = group.edge.old - from.old;
    if (count !== group.edge.next - from.next || count < 0) return;
    let position: Gap["position"] = "first";
    if (index > 0) position = "middle";
    gaps.push({ index, position, from, count, at, raw });
    at += count;
    if (raw && !group.body.every((row, i) => row.text === raw[at + i])) return;
    at += group.body.length;
    from = group.end;
  }
  const tail: Gap = { index: groups.length, position: "last", from, at, raw };
  if (!raw) return [...gaps, tail];
  if (at > raw.length) return;
  const tailCount = raw.length - at - Number(missingNewline(raw) && at < raw.length);
  return [...gaps, { ...tail, count: tailCount }];
}

function unchanged(gap: Gap) {
  const { raw, at, count = 0 } = gap;
  if (!raw) return true;
  for (let i = at; i < at + count; i++) {
    if (!raw[i]?.startsWith(" ")) return false;
  }
  return true;
}

function addRows(out: Row[], gap: Gap, bounds: [number, number], path: string) {
  const { from, raw, at } = gap;
  if (!raw) return;
  for (let i = bounds[0]; i < bounds[1]; i++) {
    const newLine = from.next + i + 1;
    out.push({
      id: path + ":context:" + newLine,
      kind: "ctx",
      oldLine: from.old + i + 1,
      newLine,
      text: raw[at + i]!,
    });
  }
}

function gapState(gap: Gap, context: ReviewContext | true, stale: boolean): ReviewGap["state"] {
  if (stale) return "stale";
  if (context === true || context.gap !== gap.index || context.status === "ready") return;
  return context.status;
}

function visibleEdges(gap: Gap, context: ReviewContext | true) {
  const { count = 0, raw } = gap;
  if (!raw || context === true) return { up: 0, down: 0 };
  const edges = context.edges.get(gap.index);
  const up = Math.min(count, edges?.up ?? 0);
  const down = Math.min(count - up, edges?.down ?? 0);
  if (count - up - down <= contextLines) return { up: count - down, down };
  return { up, down };
}

interface Expansion {
  path: string;
  context: ReviewContext | true;
  stale: boolean;
  out: Row[];
}

function endsWithoutNewline({ position, raw, count }: Gap) {
  return position === "last" && raw && count && missingNewline(raw);
}

function addGap(view: Expansion, gap: Gap, line: Row) {
  const { path, context, stale, out } = view;
  const { up, down } = visibleEdges(gap, context);
  const { position, index, count, raw } = gap;
  const start = (count ?? 0) - up;
  addRows(out, gap, [0, down], path);
  const collapsed = count === undefined || start > down;
  if (collapsed) {
    const state = gapState(gap, context, stale);
    let remaining;
    if (count !== undefined) remaining = start - down;
    out.push({ ...line, gap: { position, index, state, count: remaining } });
  }
  addRows(out, gap, [start, count ?? 0], path);
  if (!collapsed && line.kind === "hunk") out.push(line);
  if (!collapsed && endsWithoutNewline(gap)) out.push({ ...line, text: raw!.at(-1)! });
}

function mayHaveTail(last: Section) {
  return (
    last.body.length >= contextLines &&
    last.body.slice(-contextLines).every((row) => row.kind === "ctx")
  );
}

function assembled(groups: Section[], gaps: Gap[], view: Expansion) {
  for (const [index, group] of groups.entries()) {
    addGap(view, gaps[index]!, group.line);
    for (const row of group.body) view.out.push(row);
  }
  const last = groups.at(-1)!;
  const tail = gaps.at(-1)!;
  if (mayHaveTail(last) || tail.count) {
    addGap(view, tail, {
      id: view.path + ":end",
      kind: "meta",
      text: "",
      oldLine: null,
      newLine: null,
    });
  }
  return view.out;
}

export function expandContext(path: string, lines: readonly Row[], context: ReviewContext | true) {
  const parts = sections(lines);
  if (!parts || !parts.groups.length) return lines;
  const { prefix, groups } = parts;
  if (context !== true && context.status === "ready") {
    const raw = fullRows(context.patch, lines);
    const gaps = raw && gapsFor(groups, raw);
    if (gaps?.every(unchanged))
      return assembled(groups, gaps, { path, context, out: prefix, stale: false });
  }
  const basic = gapsFor(groups);
  if (!basic) return lines;
  const stale = context !== true && context.status === "ready";
  return assembled(groups, basic, { path, context, out: prefix, stale });
}
