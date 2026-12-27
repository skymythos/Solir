import { isWebScheme } from "@solir/stave";
import { normalizeBrowserUrl, type StaveState, type WorkspaceTabDescriptor } from "@solir/stave";
import type { WorkspaceFileNode } from "@solir/protocol";
import {
  FileCode2,
  FileImage,
  FileText,
  Globe,
  Search,
  Table2,
  type LucideIcon,
} from "lucide-react";
import type { TranslateFn } from "../i18n";
import { workspaceLabel, existingToolTab, tabMeta, type WorkbenchTool } from "./workbenchTools";

const resultCount = 6;
const perKindCount = 4;
const recentFileCount = 5;

export type LaunchTarget =
  | { readonly kind: "tool"; readonly tool: WorkbenchTool }
  | { readonly kind: "tab"; readonly tabId: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "url"; readonly url: string };

export interface LaunchResult {
  readonly id: string;
  readonly icon: LucideIcon;
  readonly title: string;
  readonly detail: string;
  readonly target: LaunchTarget;
}

export function browserUrl(raw: string): string | null {
  if (!raw || /[\s\\]/.test(raw)) return null;
  if (
    !/^(?:https?:\/\/|(?:localhost|\[::1\]|[a-z0-9-]+(?:\.[a-z0-9-]+)+)(?::\d+)?(?:[/?#]|$))/i.test(
      raw
    )
  )
    return null;
  const normalized = normalizeBrowserUrl(raw);
  if (!normalized) return null;
  try {
    const url = new URL(normalized);
    if (url.username || url.password || !isWebScheme(url.protocol)) return null;
    return url.href;
  } catch {
    return null;
  }
}

export function resolveFileTabTitle(path: string) {
  return path.split("/").at(-1) || path;
}

function fileIcon(path: string) {
  if (/\.(?:png|jpg|jpeg|webp|gif|svg)$/i.test(path)) return FileImage;
  if (/\.(?:csv|tsv|xlsx?)$/i.test(path)) return Table2;
  if (/\.(?:md|mdx|pdf|docx?|txt)$/i.test(path)) return FileText;
  return FileCode2;
}

function fileResult(path: string, detail: string): LaunchResult {
  return {
    id: "file:" + path,
    title: resolveFileTabTitle(path),
    detail,
    icon: fileIcon(path),
    target: { kind: "file", path },
  };
}

function pathRank(path: string, query: string) {
  const lower = path.toLowerCase();
  if (lower === query || resolveFileTabTitle(lower) === query) return 0;
  if (resolveFileTabTitle(lower).startsWith(query)) return 1;
  if (lower.includes(query)) return 2;
  return -1;
}

function matchingFiles(files: readonly WorkspaceFileNode[], query: string, seen: Set<string>) {
  const buckets: LaunchResult[][] = [[], [], []];
  for (const file of files) {
    if (file.kind !== "file" || seen.has(file.path)) continue;
    const bucket = buckets[pathRank(file.path, query)];
    if (!bucket || bucket.length >= resultCount) continue;
    seen.add(file.path);
    bucket.push(fileResult(file.path, file.path));
  }
  return buckets.flat().slice(0, resultCount);
}

export interface LauncherContext {
  readonly sideChatLabels?: ReadonlyMap<string, string>;
  readonly tools: readonly WorkbenchTool[];
  readonly locale: string;
  readonly nativeTitles: ReadonlyMap<string, string>;
  readonly tabs: readonly WorkspaceTabDescriptor[];
  readonly browsers: StaveState["browserTabs"];
  readonly files: StaveState["files"];
  readonly closed: StaveState["closedTabUndoStack"];
  readonly diffs: StaveState["diffs"];
  readonly blocks: StaveState["blockDescriptorsBySession"][string] | undefined;
  readonly dir: string;
  readonly browser: boolean;
  readonly t: TranslateFn;
}

function extraTabText(tab: WorkspaceTabDescriptor, address?: string) {
  if (tab.kind === "files") return tab.targetId ?? "";
  return address ?? tab.initialUrl ?? "";
}

function tabDetail(tab: WorkspaceTabDescriptor, ctx: LauncherContext) {
  if (tab.kind === "files" && tab.targetId) return tab.targetId;
  return ctx.t("workbench.switchTab");
}

function matchingTab(tab: WorkspaceTabDescriptor, ctx: LauncherContext, query: string) {
  if (tab.kind === "newtab") return null;
  const browser = ctx.browsers.find((b) => tab.kind === "browser" && b.tabId === tab.targetId);
  const title = workspaceLabel(tab, ctx);
  const extra = extraTabText(tab, browser?.url);
  const values = [title, extra].map((v) => v.toLowerCase());
  const nativeTitle = ctx.nativeTitles.get(tab.kind);
  if (!tab.targetId && nativeTitle) values.push(nativeTitle.toLowerCase());
  if (!values.some((v) => v.includes(query))) return null;
  const exact = values.includes(query) || (tab.kind === "files" && pathRank(extra, query) === 0);
  const result: LaunchResult = {
    id: "tab:" + tab.id,
    icon: tabMeta(tab.kind)?.icon ?? FileCode2,
    title,
    detail: tabDetail(tab, ctx),
    target: { kind: "tab", tabId: tab.id },
  };
  return { exact, result };
}

function matchWord(title: string, query: string, locale: string) {
  if (title.startsWith(query)) return true;
  if (!title.includes(query)) return false;
  if (typeof Intl.Segmenter !== "function") return title.includes(" " + query);
  const words = new Intl.Segmenter(locale, { granularity: "word" }).segment(title);
  for (const word of words) {
    if (word.isWordLike && title.startsWith(query, word.index)) return true;
  }
  return false;
}

function matchingTools(ctx: LauncherContext, query: string) {
  if (/^(?:[a-z][a-z\d+.-]*:|www\.)/i.test(query)) return [];
  return ctx.tools
    .flatMap((tool) => {
      if (existingToolTab(tool, ctx.tabs)) return [];
      const alias = ctx.nativeTitles.get(tool.kind) ?? "";
      const titles = [tool.label, alias].map((title) => title.toLocaleLowerCase(ctx.locale));
      if (!titles.some((title) => matchWord(title, query, ctx.locale))) return [];
      const result: LaunchResult = {
        id: "action:" + tool.id,
        title: tool.label,
        icon: tool.icon,
        detail: "",
        target: { kind: "tool", tool },
      };
      return { exact: titles.includes(query), result };
    })
    .toSorted((a, b) => Number(b.exact) - Number(a.exact))
    .slice(0, perKindCount);
}

function recentFiles(ctx: LauncherContext): LaunchResult[] {
  if (!ctx.closed.length) return [];
  const paths = new Set<string>();
  const files = new Set(ctx.files.filter((f) => f.kind === "file").map((f) => f.path));
  for (const tab of ctx.closed.toReversed()) {
    if (tab.kind === "files" && tab.targetId && files.has(tab.targetId)) paths.add(tab.targetId);
  }
  return [...paths]
    .slice(0, recentFileCount)
    .map((path) => fileResult(path, ctx.t("workbench.recentFiles")));
}

export function searchLauncher(ctx: LauncherContext, input: string): LaunchResult[] {
  const text = input.trim();
  if (!text) return recentFiles(ctx);
  const query = text.toLocaleLowerCase(ctx.locale);
  const actions = matchingTools(ctx, query);
  const tabs = ctx.tabs
    .flatMap((tab) => matchingTab(tab, ctx, query) ?? [])
    .toSorted((a, b) => Number(b.exact) - Number(a.exact))
    .slice(0, perKindCount);
  const seen = new Set(ctx.tabs.flatMap((tab) => (tab.kind === "files" && tab.targetId) || []));
  const files = matchingFiles(ctx.files, query, seen);
  const exactFile = (file: LaunchResult) => pathRank(file.detail, query) === 0;
  const results = [
    ...tabs.filter((t) => t.exact).map((t) => t.result),
    ...files.filter(exactFile),
    ...actions.filter((a) => a.exact).map((a) => a.result),
    ...tabs.filter((t) => !t.exact).map((t) => t.result),
    ...actions.filter((a) => !a.exact).map((a) => a.result),
    ...files.filter((f) => !exactFile(f)),
  ];
  if (!ctx.browser) return results;
  return withBrowserResults(ctx, text, results);
}

function withBrowserResults(ctx: LauncherContext, text: string, results: LaunchResult[]) {
  if (
    /^[^/]+\.(?:[cm]?[jt]sx?|py|go|rs|swift|java|mdx?|json|ya?ml|toml|sql|css|html?|txt|csv|pdf|png|svg)$/i.test(
      text
    )
  )
    return results;
  const url = browserUrl(text);
  if (url) {
    const target: LaunchResult = {
      id: "navigate",
      icon: Globe,
      title: ctx.t("workbench.openUrl", { url: text }),
      detail: "",
      target: { kind: "url", url },
    };
    if (/^https?:\/\//i.test(text) && !results.some((r) => r.target.kind === "tab"))
      results.unshift(target);
    else results.push(target);
    return results;
  }
  if (!/^(?:[a-z][a-z0-9+.-]*:|[.~])|[/\\]/i.test(text))
    results.push({
      id: "search",
      icon: Search,
      title: ctx.t("workbench.webSearch", { query: text }),
      detail: "Google",
      target: { kind: "url", url: "https://www.google.com/search?q=" + encodeURIComponent(text) },
    });
  return results;
}

function outputPath(block: NonNullable<LauncherContext["blocks"]>[number], dir: string) {
  if (!block.filePath || block.isError || block.streaming || block.toolKind === "delete") return;
  const path = block.filePath.replace(/^\.\//, "");
  if (dir && path.startsWith(dir + "/")) return path.slice(dir.length + 1);
  return path;
}

export function suggestedFiles(ctx: LauncherContext): LaunchResult[] {
  const available = new Set(ctx.files.filter((f) => f.kind === "file").map((f) => f.path));
  const output = new Set<string>();
  const blocks = ctx.blocks ?? [];
  for (let i = blocks.length - 1; i >= 0 && output.size < resultCount; i--) {
    const block = blocks[i];
    if (!block) continue;
    const path = outputPath(block, ctx.dir);
    if (path && available.has(path)) output.add(path);
  }
  for (const diff of ctx.diffs) {
    if (output.size === 6) break;
    if (available.has(diff.path)) output.add(diff.path);
  }
  return [...output].map((path) => fileResult(path, path));
}
