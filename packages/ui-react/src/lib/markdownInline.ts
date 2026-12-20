export type MarkdownLinkTarget =
  | { readonly kind: "external"; readonly url: string }
  | { readonly kind: "file"; readonly path: string; readonly lineRef?: string }
  | { readonly kind: "artifact"; readonly relPath: string }
  | { readonly kind: "thread"; readonly sessionId: string }
  | { readonly kind: "conversation"; readonly id: string }
  | { readonly kind: "relative"; readonly path: string; readonly lineRef?: string };

export type MarkdownInlineToken =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "code"; readonly code: string }
  | { readonly type: "strong"; readonly content: string }
  | { readonly type: "em"; readonly content: string }
  | { readonly type: "del"; readonly content: string }
  | { readonly type: "link"; readonly label: string; readonly target: MarkdownLinkTarget };

function decodePathSafely(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function splitPathAndLineRef(raw: string): { path: string; lineRef?: string } {
  const hashIdx = raw.indexOf("#");
  if (hashIdx < 0) {
    const location = /:L?([1-9]\d*)(?::\d+)?$/i.exec(raw);
    if (location)
      return { path: decodePathSafely(raw.slice(0, location.index)), lineRef: "L" + location[1] };
    return { path: decodePathSafely(raw) };
  }
  const path = decodePathSafely(raw.slice(0, hashIdx));
  const lineRef = raw.slice(hashIdx + 1).trim();
  if (!lineRef) return { path };
  return { path, lineRef };
}

function parseFileTarget(trimmed: string): MarkdownLinkTarget | null {
  const afterScheme = trimmed.slice("file://".length);
  const { path, lineRef } = splitPathAndLineRef(afterScheme);
  if (!path) return null;
  if (lineRef) return { kind: "file", path, lineRef };
  return { kind: "file", path };
}

function hasSchemePrefix(raw: string): boolean {
  const colonIdx = raw.indexOf(":");
  if (colonIdx < 0) return false;
  const slashIdx = raw.indexOf("/");
  if (slashIdx >= 0 && slashIdx < colonIdx) return false;
  return true;
}

function containsParentTraversal(path: string): boolean {
  const parts = path.split("/");
  return parts.some((seg) => seg === "..");
}

function parseRelativeTarget(trimmed: string): MarkdownLinkTarget | null {
  if (trimmed.startsWith("//") || trimmed.startsWith("#")) return null;
  const { path, lineRef } = splitPathAndLineRef(trimmed);
  if (!path || hasSchemePrefix(path) || containsParentTraversal(path)) return null;
  if (path.startsWith("/")) {
    if (lineRef) return { kind: "file", path, lineRef };
    return { kind: "file", path };
  }
  if (lineRef) return { kind: "relative", path, lineRef };
  return { kind: "relative", path };
}

function parseSolirSchemeTarget(trimmed: string, lower: string): MarkdownLinkTarget | null {
  if (lower.startsWith("solir://artifact/")) {
    const relPath = decodePathSafely(trimmed.slice("solir://artifact/".length)).replace(/^\/+/, "");
    if (!relPath || containsParentTraversal(relPath)) return null;
    return { kind: "artifact", relPath };
  }
  const sessionId = decodePathSafely(trimmed.slice("solir://thread/".length))
    .replace(/^\/+/, "")
    .trim();
  if (!sessionId || sessionId.includes("/") || containsParentTraversal(sessionId)) return null;
  return { kind: "thread", sessionId };
}

export function parseMarkdownLinkTarget(rawHref: string): MarkdownLinkTarget | null {
  const trimmed = rawHref.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("https://") || lower.startsWith("http://")) {
    return { kind: "external", url: trimmed };
  }
  if (lower.startsWith("file://")) {
    return parseFileTarget(trimmed);
  }
  if (lower.startsWith("solir://artifact/") || lower.startsWith("solir://thread/")) {
    return parseSolirSchemeTarget(trimmed, lower);
  }
  if (lower.startsWith("conversation://")) {
    const id = trimmed.slice("conversation://".length).trim();
    if (!id) return null;
    return { kind: "conversation", id };
  }
  return parseRelativeTarget(trimmed);
}

function findClosingBacktick(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") return -1;
    if (ch === "`") return i;
    i += 1;
  }
  return -1;
}

function findLinkCloseBracket(text: string, openIdx: number): number {
  let depth = 0;
  let inCode = false;
  for (let i = openIdx + 1; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\n") return -1;
    if (ch === "`") {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    if (ch === "[") depth += 1;
    if (ch === "]" && depth === 0) return i;
    if (ch === "]") depth -= 1;
  }
  return -1;
}

function findClosingParen(text: string, openParenIdx: number): number {
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") return -1;
    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch !== ")") {
      i += 1;
      continue;
    }
    depth -= 1;
    if (depth === 0) return i;
    i += 1;
  }
  return -1;
}

function tryParseLinkAt(
  text: string,
  idx: number
): { token: MarkdownInlineToken; next: number } | null {
  if (text[idx] !== "[") return null;
  const closeBracket = findLinkCloseBracket(text, idx);
  if (closeBracket < 0 || text[closeBracket + 1] !== "(") return null;
  const closeParen = findClosingParen(text, closeBracket + 1);
  if (closeParen < 0) return null;
  const label = text.slice(idx + 1, closeBracket);
  const dest = text.slice(closeBracket + 2, closeParen).trim();
  if (!label || !dest) return null;
  const target = parseMarkdownLinkTarget(dest);
  if (!target) {
    return { token: { type: "text", text: label }, next: closeParen + 1 };
  }
  return { token: { type: "link", label, target }, next: closeParen + 1 };
}

function matchDoubleMarker(text: string, idx: number): "**" | "__" | "~~" | "" {
  const pair = text.slice(idx, idx + 2);
  if (pair === "__" && /[\w/]/.test(text[idx - 1] ?? "")) return "";
  if (pair === "**" || pair === "__" || pair === "~~") return pair;
  return "";
}

function buildDelimitedToken(marker: "**" | "__" | "~~", content: string): MarkdownInlineToken {
  if (marker === "~~") return { type: "del", content };
  return { type: "strong", content };
}

function findDoubleMarkerClose(text: string, start: number, marker: string): number {
  const nlIdx = text.indexOf("\n", start);
  const closeIdx = text.indexOf(marker, start);
  if (closeIdx <= start) return -1;
  if (nlIdx >= 0 && closeIdx > nlIdx) return -1;
  return closeIdx;
}

function tryParseDoubleDelimitedAt(
  text: string,
  idx: number
): { token: MarkdownInlineToken; next: number } | null {
  const marker = matchDoubleMarker(text, idx);
  if (!marker) return null;
  const openEnd = idx + 2;
  if (/\s/.test(text[openEnd] ?? "")) return null;
  const closeIdx = findDoubleMarkerClose(text, openEnd, marker);
  if (closeIdx < 0) return null;
  const content = text.slice(openEnd, closeIdx);
  if (!content || /\s$/.test(content)) return null;
  return { token: buildDelimitedToken(marker, content), next: closeIdx + 2 };
}

function findSingleDelimiterClose(text: string, start: number, marker: "*" | "_"): number {
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") return -1;
    const boundaryOk = marker === "*" || !/[a-zA-Z0-9_]/.test(text[i + 1] ?? "");
    if (ch === marker && text[i - 1] !== " " && text[i + 1] !== marker && boundaryOk) return i;
    i += 1;
  }
  return -1;
}

function isEmphasisOpenValid(text: string, idx: number, marker: "*" | "_"): boolean {
  if (text[idx + 1] === marker || text[idx - 1] === marker) return false;
  if (marker === "_" && /[\w/]/.test(text[idx - 1] ?? "")) return false;
  return !/\s/.test(text[idx + 1] ?? "");
}

function tryParseSingleEmphasisAt(
  text: string,
  idx: number
): { token: MarkdownInlineToken; next: number } | null {
  const marker = text[idx];
  if (marker !== "*" && marker !== "_") return null;
  if (!isEmphasisOpenValid(text, idx, marker)) return null;
  const closeIdx = findSingleDelimiterClose(text, idx + 1, marker);
  if (closeIdx <= idx + 1) return null;
  return { token: { type: "em", content: text.slice(idx + 1, closeIdx) }, next: closeIdx + 1 };
}

function tryParseInlineAt(
  text: string,
  idx: number
): { token: MarkdownInlineToken; next: number } | null {
  if (text[idx] === "`") {
    const close = findClosingBacktick(text, idx);
    if (close > idx + 1) {
      return { token: { type: "code", code: text.slice(idx + 1, close) }, next: close + 1 };
    }
  }
  return (
    tryParseLinkAt(text, idx) ??
    tryParseDoubleDelimitedAt(text, idx) ??
    tryParseSingleEmphasisAt(text, idx)
  );
}

function pushTextToken(tokens: MarkdownInlineToken[], buf: string): void {
  if (!buf) return;
  tokens.push({ type: "text", text: buf });
}

export function tokenizeMarkdownInline(text: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = [];
  let plain = "";
  let i = 0;
  while (i < text.length) {
    const parsed = tryParseInlineAt(text, i);
    if (parsed) {
      pushTextToken(tokens, plain);
      plain = "";
      tokens.push(parsed.token);
      i = parsed.next;
      continue;
    }
    plain += text[i] ?? "";
    i += 1;
  }
  pushTextToken(tokens, plain);
  return tokens;
}
