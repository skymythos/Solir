import type { StreamBlock } from "@solir/protocol";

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
  if (!record(value) || typeof value.url !== "string" || value.url.length > 4096) return;
  let url: URL;
  try {
    url = new URL(value.url);
  } catch {
    return;
  }
  if (url.username || url.password || !["https:", "http:"].includes(url.protocol)) return;
  return {
    url: url.href,
    host: url.host,
    title: field(value.title, 320) || url.hostname,
    snippet: field(value.snippet, 600),
  };
}
function entries(list: unknown, limit: number): readonly unknown[] {
  if (!Array.isArray(list)) return [];
  return list.slice(0, limit);
}
function fields(value: unknown): WebActivity | null {
  if (!record(value)) return null;
  const { action } = value;
  if (action !== "search" && action !== "openPage" && action !== "findInPage") return null;
  const sources = new Map<string, WebSource>();
  const queries = new Set<string>();
  for (const raw of entries(value.sources, 24)) {
    const row = source(raw);
    if (row) sources.set(row.url, row);
  }
  for (const raw of entries(value.queries, 12)) {
    const query = field(raw, 512);
    if (query) queries.add(query);
  }
  return {
    action,
    queries: [...queries],
    pattern: field(value.pattern, 512),
    sources: [...sources.values()],
    truncated: value.truncated === true,
  };
}
function parse(raw: string) {
  if (!raw || raw.length > 48 * 1024) return null;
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
