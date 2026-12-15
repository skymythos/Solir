export type SyntaxTokenTone = "plain" | "keyword" | "string" | "comment" | "number" | "type" | "fn";

export interface SyntaxToken {
  readonly text: string;
  readonly tone: SyntaxTokenTone;
}

const KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "chan",
  "class",
  "const",
  "continue",
  "def",
  "default",
  "defer",
  "elif",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "fn",
  "for",
  "from",
  "func",
  "function",
  "go",
  "guard",
  "if",
  "impl",
  "import",
  "in",
  "interface",
  "let",
  "map",
  "match",
  "mod",
  "mut",
  "new",
  "nil",
  "none",
  "null",
  "package",
  "pass",
  "private",
  "pub",
  "public",
  "raise",
  "range",
  "readonly",
  "return",
  "select",
  "self",
  "static",
  "struct",
  "switch",
  "throw",
  "trait",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "use",
  "var",
  "void",
  "where",
  "while",
  "with",
  "yield",
]);

const HASH_COMMENT_LANGS = new Set([
  "py",
  "python",
  "sh",
  "bash",
  "zsh",
  "shell",
  "yaml",
  "yml",
  "toml",
  "rb",
  "ruby",
  "makefile",
]);

function isIdentStart(ch: string): boolean {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function scanQuoted(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === "\\" && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (line[i] === quote) return i + 1;
    i += 1;
  }
  return line.length;
}

function scanNumber(line: string, start: number): number {
  let i = start;
  while (i < line.length && /[0-9a-fA-FxXoObB._]/.test(line[i] ?? "")) {
    i += 1;
  }
  return i;
}

function scanIdentifier(line: string, start: number): number {
  let i = start + 1;
  while (i < line.length && isIdentPart(line[i] ?? "")) {
    i += 1;
  }
  return i;
}

function classifyIdentifier(word: string, nextChar: string): SyntaxTokenTone {
  if (KEYWORDS.has(word.toLowerCase())) return "keyword";
  if (nextChar === "(") return "fn";
  const first = word[0] ?? "";
  if (first >= "A" && first <= "Z" && word.length > 1) return "type";
  return "plain";
}

function isCommentStart(line: string, idx: number, allowHash: boolean): boolean {
  const ch = line[idx] ?? "";
  const next = line[idx + 1] ?? "";
  if (ch === "/" && next === "/") return true;
  if (ch === "-" && next === "-") return true;
  return allowHash && ch === "#";
}

function pushToken(tokens: SyntaxToken[], text: string, tone: SyntaxTokenTone): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.tone === tone) {
    tokens[tokens.length - 1] = { text: last.text + text, tone };
    return;
  }
  tokens.push({ text, tone });
}

export function tokenizeCodeLine(line: string, lang: string): readonly SyntaxToken[] {
  const allowHash = HASH_COMMENT_LANGS.has(lang.toLowerCase().trim());
  const tokens: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    if (isCommentStart(line, i, allowHash)) {
      pushToken(tokens, line.slice(i), "comment");
      break;
    }
    const ch = line[i] ?? "";
    if (ch === '"' || ch === "'" || ch === "`") {
      const end = scanQuoted(line, i, ch);
      pushToken(tokens, line.slice(i, end), "string");
      i = end;
      continue;
    }
    if (isDigit(ch)) {
      const end = scanNumber(line, i);
      pushToken(tokens, line.slice(i, end), "number");
      i = end;
      continue;
    }
    if (isIdentStart(ch)) {
      const end = scanIdentifier(line, i);
      const word = line.slice(i, end);
      pushToken(tokens, word, classifyIdentifier(word, line[end] ?? ""));
      i = end;
      continue;
    }
    pushToken(tokens, ch, "plain");
    i += 1;
  }
  return tokens;
}

export const SYNTAX_TONE_CLASSES: Readonly<Record<SyntaxTokenTone, string>> = {
  plain: "text-foreground",
  keyword: "text-[#8250df] dark:text-[#d2a8ff] font-medium",
  string: "text-[#0a3069] dark:text-[#a5d6ff]",
  comment: "text-muted-foreground italic",
  number: "text-[#0550ae] dark:text-[#79c0ff]",
  type: "text-[#953800] dark:text-[#ffa657]",
  fn: "text-[#6639ba] dark:text-[#d2a8ff]",
};
