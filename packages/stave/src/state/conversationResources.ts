import { browserLimits, isWebScheme } from "../types/browser";
import { webActivity } from "./webActivity";
import type { StreamBlock } from "@solir/protocol";

const maximumTitleLength = 240;
const maximumRows = 100;

export type ResourceGroup = "sources" | "outputs";
export type ResourceKind =
  | "file"
  | "image"
  | "document"
  | "url"
  | "search"
  | "tool"
  | "pull-request"
  | "site";

export interface ConversationResource {
  readonly blockId: string;
  readonly turnId?: string;
  readonly sourceSessionId?: string;
  readonly eventSeq?: number;
  readonly group: ResourceGroup;
  readonly kind: ResourceKind;
  readonly title: string;
  readonly value: string;
}
export interface ResourcePage {
  readonly epoch: number;
  readonly cursor: number;
  readonly rows: readonly ConversationResource[];
  readonly status: "loading" | "failed" | "ready";
}
type Entry = Pick<ConversationResource, "group" | "kind" | "title" | "value">;
const singleLine = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, maximumTitleLength);
function fileKind(path: string): ResourceKind {
  if (/\.(png|jpg|jpeg|svg|gif|webp|avif|bmp|heif|tiff?)$/i.test(path)) return "image";
  if (/\.(pptx?|docx?|pdf|odt|rtf|xlsx?|csv|epub|pages|key|numbers)$/i.test(path))
    return "document";
  if (/\.html?$/i.test(path)) return "site";
  return "file";
}
function fileEntry(raw: string, group: ResourceGroup, label?: string): Entry | undefined {
  let path = raw.replace(/^file:\/\//i, "").replace(/^\.\//, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    return;
  }
  if (!path || path.startsWith("//") || path.includes("\\") || path.split("/").includes(".."))
    return;
  if (/^[a-z][a-z\d+.-]*:|[\p{Cc}]/iu.test(path)) return;
  const plain = path.split("#")[0] ?? path;
  const title = singleLine(label || plain.split("/").pop() || path);
  return { group, kind: fileKind(plain), title, value: path };
}
function urlEntry(raw: string, label?: string): Entry | undefined {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.username || url.password || !isWebScheme(url.protocol)) return;
  const title = singleLine(label || url.hostname);
  if (url.hostname === "github.com" && /^\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(url.pathname))
    return { group: "outputs", kind: "pull-request", title, value: url.href };
  if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
    return { group: "outputs", kind: "site", title, value: url.href };
  return { group: "sources", kind: "url", title, value: url.href };
}
function link(raw: string, label: string | undefined, image: boolean) {
  if (/^https?:\/\//i.test(raw)) return urlEntry(raw, label);
  if (raw.startsWith("#")) return;
  let group: ResourceGroup = "sources";
  if (image || fileKind(raw.split("#")[0] ?? raw) !== "file") group = "outputs";
  return fileEntry(raw, group, label);
}

function links(content: string) {
  const rows: Entry[] = [];
  const pattern =
    /(!?)\[([^\]\n]{0,240})\]\((?:<([^>\n]+)>|([^\s)]+))\)|https?:\/\/[^\s<>"'`)\]]+/gi;
  for (const found of content.matchAll(pattern)) {
    const raw = found[3] ?? found[4] ?? found[0].replace(/[.,;:!?]+$/, "");
    if (raw.length > browserLimits.urlChars) continue;
    const item = link(raw, found[2], found[1] === "!");
    if (item) rows.push(item);
    if (rows.length >= maximumRows) break;
  }
  return rows;
}

function fileActivity(b: StreamBlock): Entry | undefined {
  const meta = b.meta;
  const path = meta?.filePath;
  if (!path || meta.toolKind === "delete") return;
  let group: ResourceGroup = "sources";
  if (
    b.kind === "diff" ||
    b.kind === "artifact" ||
    ["edit", "write", "add", "create", "update"].includes(meta.toolKind ?? "")
  )
    group = "outputs";
  return fileEntry(path, group);
}

function searchActivity(b: StreamBlock): Entry | undefined {
  if (webActivity(b)?.action === "openPage") return;
  const query = singleLine(b.meta?.command || b.title || b.content);
  if (query) return { kind: "search", group: "sources", title: query, value: query };
}

function incomplete(b: StreamBlock) {
  return b.role === "user" || b.streaming || b.meta?.isError || b.meta?.toolStatus === "proposed";
}

function toolActivity(b: StreamBlock): Entry | undefined {
  const kind = b.meta?.toolKind;
  if (kind === "web_search" || kind === "search") return searchActivity(b);
  if ((kind === "mcp" || kind === "mcp_app") && b.title)
    return { kind: "tool", group: "sources", title: b.title, value: b.title };
  if (b.kind === "artifact" && b.title)
    return { kind: "tool", group: "outputs", title: b.title, value: b.title };
  return;
}

function relatedResources(b: StreamBlock): Entry[] {
  const activity = webActivity(b);
  if (activity)
    return activity.sources.map((s) => ({
      group: "sources",
      kind: "url",
      title: s.title,
      value: s.url,
    }));
  if (b.kind === "text" || b.meta?.toolKind === "web_search" || b.kind === "artifact")
    return links(b.content);
  return [];
}

const byBlock = new WeakMap<StreamBlock, readonly ConversationResource[]>();

export function blockResources(b: StreamBlock): readonly ConversationResource[] {
  if (incomplete(b)) return [];
  const cached = byBlock.get(b);
  if (cached) return cached;
  const rows: Entry[] = [];
  const primary = fileActivity(b) ?? toolActivity(b);
  if (primary) rows.push(primary);
  rows.push(...relatedResources(b));
  const items = rows.map((row) => ({
    ...row,
    blockId: b.id,
    turnId: b.meta?.turnId,
    sourceSessionId: b.meta?.sourceSessionId,
    eventSeq: b.meta?.eventSeq,
  }));
  byBlock.set(b, items);
  return items;
}

export function collectResources(rows: readonly ConversationResource[]) {
  const seen = new Set<string>();
  const results: Record<ResourceGroup, ConversationResource[]> = { sources: [], outputs: [] };
  for (const row of rows) {
    const key = [row.group, row.kind, row.value].join("\n");
    if (seen.has(key)) continue;
    seen.add(key);
    results[row.group].push(row);
  }
  return results;
}
