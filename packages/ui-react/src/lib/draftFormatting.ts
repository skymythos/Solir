export interface DraftRange {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export const styles = ["paragraph", "h1", "h2", "h3", "ordered", "unordered"] as const;
export type TextStyle = (typeof styles)[number];
export const marks = { bold: "**", italic: "_", code: "`" };
export type TextMark = keyof typeof marks;

function insert(range: DraftRange, value: string, left = 0, right = 0) {
  const { text, start, end } = range;
  return {
    text: text.slice(0, start) + value + text.slice(end),
    start: start + left,
    end: start + value.length - right,
  };
}

export function formatMark(range: DraftRange, mark: TextMark): DraftRange {
  const { text, start, end } = range;
  const tag = marks[mark];
  const size = tag.length;
  const body = text.slice(start, end);
  if (body.includes("\n")) return markLines(range, body, mark);
  if (body.trim() && body.trim() !== body) {
    const first = start + body.length - body.trimStart().length;
    return formatMark({ text, start: first, end: first + body.trim().length }, mark);
  }
  if (text.slice(0, start).endsWith(tag) && text.slice(end).startsWith(tag))
    return insert({ text, start: start - size, end: end + size }, body);
  if (body.length >= size * 2 && body.startsWith(tag) && body.endsWith(tag))
    return insert(range, body.slice(size, -size));
  return insert(range, tag + body + tag, size, size);
}

function markLines(range: DraftRange, body: string, mark: TextMark): DraftRange {
  const lines = body.split("\n").map((line) => {
    const lead = /^[ \t]*(?:(?:#{1,6}|[-+*]|\d+[.)]|>)[ \t]+)?/u.exec(line)?.[0] ?? "";
    const base = line.slice(lead.length).trimEnd();
    if (!base) return line;
    const value = formatMark({ text: base, start: 0, end: base.length }, mark);
    return lead + value.text + line.slice(lead.length + base.length);
  });
  return insert(range, lines.join("\n"));
}

const prefixes = { paragraph: "", h1: "# ", h2: "## ", h3: "### ", unordered: "- " };
const prefix = /^(?:#{1,3}|[-+*]|\d+[.)])[ \t]+/;
export function formatLines(range: DraftRange, style: TextStyle) {
  const { text } = range;
  const start = text.slice(0, range.start).lastIndexOf("\n") + 1;
  let stop = range.end;
  if (stop > start && stop > range.start && text[stop - 1] === "\n") stop--;
  let end = text.indexOf("\n", stop);
  if (end < 0) end = text.length;
  const lines = text.slice(start, end).split("\n");
  let count = 0;
  const value = lines
    .map((line) => {
      if (lines.length > 1 && !line.trim()) return line;
      const clean = line.replace(prefix, "");
      if (style === "ordered") return ++count + ". " + clean;
      return prefixes[style] + clean;
    })
    .join("\n");
  if (range.start === range.end) return insert({ text, start, end }, value, value.length);
  return insert({ text, start, end }, value);
}

export function linkAt(range: DraftRange) {
  const { text, start, end } = range;
  const left = text.lastIndexOf("[", start);
  if (left < 0) return;
  const found = /^\[([^\]\n]*)\]\((https?:\/\/[^)\s]+)\)/i.exec(text.slice(left));
  if (!found || end > left + found[0].length) return;
  return { text, start: left, end: left + found[0].length, label: found[1], url: found[2] };
}

export function draftLink(range: DraftRange, raw: string | null) {
  const current = linkAt(range);
  if (raw === null && current) return insert(current, current.label ?? "");
  const url = linkUrl(raw);
  if (!url) return;
  const target = url.href.replaceAll("(", "%28").replaceAll(")", "%29");
  const label = current?.label || range.text.slice(range.start, range.end) || url.host;
  const suffix = "](" + target + ")";
  return insert(current ?? range, "[" + label.replaceAll("]", "\\]") + suffix, 1, suffix.length);
}

function linkUrl(raw: string | null) {
  if (!raw || !/^https?:\/\//i.test(raw.trim())) return;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return;
  }
  if (url.username || url.password) return;
  return url;
}

export const formatLabels = {
  paragraph: "format.paragraph",
  h1: "format.h1",
  h2: "format.h2",
  h3: "format.h3",
  ordered: "format.ordered",
  unordered: "format.unordered",
  bold: "format.bold",
  italic: "format.italic",
  code: "format.code",
} as const;
