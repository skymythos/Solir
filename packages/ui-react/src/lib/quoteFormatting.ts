export interface SplitLeadingQuoteResult {
  readonly quoteLines: readonly string[];
  readonly body: string;
}

export function buildQuoteExcerpt(raw: string, maxChars = 600): string {
  const collapsed = raw.trim().replace(/\n{3,}/g, "\n\n");
  if (!collapsed) return "";
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, maxChars).trimEnd()}…`;
}

export function splitLeadingQuote(content: string): SplitLeadingQuoteResult {
  const lines = content.split(/\r?\n/);
  const quoteLines: string[] = [];
  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx] ?? "";
    if (!line.startsWith(">")) break;
    quoteLines.push(line.replace(/^>\s?/, ""));
    idx += 1;
  }
  if (quoteLines.length === 0 || idx >= lines.length) {
    return { quoteLines: [], body: content };
  }
  if ((lines[idx] ?? "").trim() !== "") {
    return { quoteLines: [], body: content };
  }
  const body = lines
    .slice(idx + 1)
    .join("\n")
    .trimStart();
  if (!body) {
    return { quoteLines: [], body: content };
  }
  return { quoteLines, body };
}
