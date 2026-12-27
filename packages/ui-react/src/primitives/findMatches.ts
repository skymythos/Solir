const firstLowSurrogate = 0xdc00;
const lastLowSurrogate = 0xdfff;
const captureLimit = 100;

export type SearchFlags = { query: string; sensitive: boolean; whole: boolean; regex: boolean };
export type SearchHit = { from: number; to: number; groups?: readonly (string | undefined)[] };
export type SearchFailure = "invalid" | "slow" | "noRegex";
export interface SearchResult {
  readonly hits: readonly SearchHit[];
  readonly clipped?: boolean;
  readonly failure?: SearchFailure;
  readonly pending?: boolean;
}

export const noMatches: SearchResult = { hits: [] };
export const MATCH_LIMIT = 10000;
const word = /^[\p{L}\p{N}\p{M}_]/u;

function partOfWord(text: string, from: number, to: number) {
  const previous = text.charCodeAt(from - 1);
  const start = from - 1 - Number(previous >= firstLowSurrogate && previous <= lastLowSurrogate);
  return (start >= 0 && word.test(text.slice(start, from))) || word.test(text.slice(to, to + 2));
}

function pattern({ query, sensitive, regex }: SearchFlags) {
  let flags = "gu";
  if (!sensitive) flags += "i";
  if (regex) return new RegExp(query, flags + "m");
  return new RegExp(query.replace(/[.*+?^$\x7b\x7d()|[\]\\]/gu, "\\$&"), flags);
}

function collectMatches(
  text: string,
  options: SearchFlags,
  re: RegExp,
  limit: number
): SearchResult {
  const hits: SearchHit[] = [];
  for (const match of text.matchAll(re)) {
    const from = match.index;
    const to = from + match[0].length;
    if (from === to || (options.whole && partOfWord(text, from, to))) continue;
    if (hits.length >= limit) return { hits, clipped: true };
    const hit: SearchHit = { from, to };
    if (options.regex) hit.groups = match.slice(0, captureLimit);
    hits.push(hit);
  }
  return { hits };
}

export type TextMatcher = (text: string, limit?: number) => SearchResult;
export function createTextMatcher(options: SearchFlags): TextMatcher {
  if (!options.query) return () => noMatches;
  try {
    const re = pattern(options);
    return (text, limit = MATCH_LIMIT) => collectMatches(text, options, re, limit);
  } catch {
    return () => ({ hits: [], failure: "invalid" });
  }
}

export function findMatches(text: string, options: SearchFlags, limit = MATCH_LIMIT) {
  return createTextMatcher(options)(text, limit);
}

export function expandReplacement(value: string, hit: SearchHit) {
  const { groups } = hit;
  if (!groups) return value;
  return value.replace(/\$(\d{1,2}|&|\$)/g, (token: string, key: string) => {
    if (key === "$") return "$";
    if (key === "&") return groups[0] ?? "";
    const index = Number(key);
    if (index < groups.length) return groups[index] ?? "";
    const first = Number(key[0]);
    if (key.length === 2 && first > 0 && first < groups.length)
      return (groups[first] ?? "") + key.slice(1);
    return token;
  });
}

export function replaceMatches(text: string, hits: readonly SearchHit[], value: string) {
  let last = 0;
  const parts: string[] = [];
  for (const hit of hits) {
    parts.push(text.slice(last, hit.from), expandReplacement(value, hit));
    last = hit.to;
  }
  parts.push(text.slice(last));
  return parts.join("");
}
