import { browserLimits, isWebScheme } from "../types/browser";
import type { StreamBlock } from "@solir/protocol";

const titleLength = 320;
const snippetLength = 600;
const maximumSources = 24;
const maximumQueries = 12;
const queryLength = 512;
const maximumActivityBytes = 48 * 1024;
const webAction = { search: "search", openPage: "openPage", findInPage: "findInPage" } as const;

export interface WebSource {
  readonly url: string;
  readonly host: string;
  readonly title: string;
  readonly snippet: string;
}
export interface WebActivity {
  readonly action: "search" | "openPage" | "findInPage";
  readonly pattern: string;
  readonly queries: readonly string[];
  readonly sources: readonly WebSource[];
  readonly truncated: boolean;
}
const byBlock = new WeakMap<StreamBlock, WebActivity | null>();
function field(value: unknown, limit: number) {
  if (typeof value !== "string") return "";
  return value.slice(0, limit).replace(/\s+/gu, " ").trim();
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function source(value: unknown): WebSource | undefined {
  if (!record(value) || typeof value.url !== "string" || value.url.length > browserLimits.urlChars)
    return;
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    return;
  }
  if (url.username || url.password || !isWebScheme(url.protocol)) return;
  return {
    url: url.href,
    host: url.host,
    title: field(value.title, titleLength) || url.hostname,
    snippet: field(value.snippet, snippetLength),
  };
}
function entries(list: unknown, limit: number): readonly unknown[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, limit);
}
function fields(value: unknown): WebActivity | null {
  if (!record(value)) return null;
  const { action } = value;
  if (
    action !== webAction.search &&
    action !== webAction.openPage &&
    action !== webAction.findInPage
  )
    return null;
  const sources = new Map<string, WebSource>();
  const queries = new Set<string>();
  for (const raw of entries(value.sources, maximumSources)) {
    const row = source(raw);
    if (row) sources.set(row.url, row);
  }
  for (const raw of entries(value.queries, maximumQueries)) {
    const query = field(raw, queryLength);
    if (query) queries.add(query);
  }
  return {
    action,
    queries: [...queries],
    pattern: field(value.pattern, queryLength),
    sources: [...sources.values()],
    truncated: value.truncated === true,
  };
}
function parse(raw: string) {
  if (!raw || raw.length > maximumActivityBytes) return null;
  try {
    return fields(JSON.parse(raw));
  } catch {
    return null;
  }
}
export function webActivity(block: StreamBlock) {
  if (block.meta?.toolKind !== "web_search") return null;
  const cached = byBlock.get(block);
  if (cached !== undefined) return cached;
  const parsed = parse(block.content);
  byBlock.set(block, parsed);
  return parsed;
}
