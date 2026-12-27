import { tokenizeMarkdownInline, type MarkdownInlineToken } from "./markdownInline";

const defaultQuoteLength = 600;
const minimumParseWindow = 4096;

function plainToken(token: MarkdownInlineToken) {
  if (token.type === "link") return token.label;
  if (token.type === "code") return token.code;
  if (token.type === "text") return token.text;
  return token.content;
}
export function messageExcerpt(text: string, limit = defaultQuoteLength) {
  const summary = tokenizeMarkdownInline(text.slice(0, Math.max(minimumParseWindow, limit * 4)))
    .map(plainToken)
    .join("");
  return buildQuoteExcerpt(summary, limit);
}
interface SplitLeadingQuoteResult {
  readonly quoteLines: readonly string[];
  readonly body: string;
}

export function buildQuoteExcerpt(raw: string, maxChars = defaultQuoteLength): string {
  const collapsed = raw.trim().replace(/\n{3,}/g, "\n\n");
  if (!collapsed) return "";
  let characters: string[];
  if (typeof Intl.Segmenter === "function") {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    characters = Array.from(segmenter.segment(collapsed), ({ segment }) => segment);
  } else {
    characters = Array.from(collapsed);
  }
  if (characters.length <= maxChars) return collapsed;
  return `${characters.slice(0, maxChars).join("").trimEnd()}…`;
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

export function previewSnippet(raw: string, limit: number): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= limit) return normalized;
  return normalized.slice(0, limit - 1) + "…";
}
