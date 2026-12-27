import type { SkillInfo, WorkspaceFileNode } from "@solir/protocol";
import {
  referenceLimits,
  browserReference,
  mentionSessions,
  type ComposerReference,
  type ReferenceKind,
  type StaveState,
} from "@solir/stave";
import type { MessageKey, TranslateFn } from "../i18n";

const suggestionCount = 30;
const defaultFiles = 5;
const maximumResults = 60;

export type MentionCategory = Exclude<ReferenceKind, "paste" | "review" | "checks">;
type TrailingMention = {
  readonly trigger: "@" | "$";
  readonly query: string;
  readonly start: number;
  readonly end: number;
};
export type MentionItem = {
  readonly id: string;
  readonly type: MentionCategory | "skill" | "category";
  readonly label: string;
  readonly detail: string;
  readonly category?: MentionCategory;
  readonly reference?: ComposerReference;
  readonly sessionId?: string;
};

export const categoryName: Record<ReferenceKind, MessageKey> = {
  file: "mention.file",
  folder: "mention.folder",
  chat: "mention.chat",
  live: "mention.live",
  agent: "mention.agent",
  browser: "mention.browser",
  mcp: "mention.mcp",
  app: "mention.app",
  paste: "mention.paste",
  review: "pr.comment",
  checks: "pr.checks",
};
const categories: readonly MentionCategory[] = [
  "file",
  "folder",
  "chat",
  "live",
  "agent",
  "browser",
  "mcp",
  "app",
];

export function extractTrailingMention(
  draft: string,
  caret = draft.length
): TrailingMention | null {
  const match = /(?:^|\s)([@$])([^\s]*)$/.exec(draft.slice(0, caret));
  if (!match) return null;
  const trigger = match[1];
  if (trigger !== "@" && trigger !== "$") return null;
  const query = match[2] ?? "";
  return { trigger, query, start: caret - query.length - 1, end: caret };
}

export function withoutMention(draft: string, mention: TrailingMention) {
  return draft.slice(0, mention.start) + draft.slice(mention.end);
}

function reference(
  type: MentionCategory,
  key: string,
  label: string,
  { detail, text }: { detail: string; text: string }
): MentionItem {
  const id = type + ":" + key;
  const name = label.slice(0, referenceLimits.label);
  return { type, id, label: name, detail, reference: { id, kind: type, label: name, text } };
}

function fileRefs(files: readonly WorkspaceFileNode[]) {
  const items = new Map<string, MentionItem>();
  const folder = (path: string) => {
    if (!path || items.has(path)) return;
    items.set(
      path,
      reference("folder", path, path.split("/").at(-1) ?? path, {
        detail: path,
        text: "@" + path + "/",
      })
    );
  };
  for (const file of files) {
    if (file.kind === "file")
      items.set(
        file.path,
        reference("file", file.path, file.name, { detail: file.path, text: "@" + file.path })
      );
    if (file.kind === "directory") folder(file.path);
    const parents = file.path.split("/");
    while (parents.length > 1) {
      parents.pop();
      folder(parents.join("/"));
    }
  }
  return [...items.values()];
}

function chatRefs(state: StaveState): MentionItem[] {
  return mentionSessions(state).map((s) => ({
    type: "chat",
    id: "chat:" + s.id,
    sessionId: s.id,
    label: s.title.slice(0, referenceLimits.label),
    detail: s.branch || s.cli,
  }));
}

function browserLabel(title: string, url: string) {
  if (!title || /https?:\/\/|\S[?#]\S/i.test(title)) return url;
  return title;
}

export function browserRefs(state: StaveState) {
  const owned = new Set(
    state.workspaceTabs
      .filter(
        (x) => x.kind === "browser" && (!x.sessionId || x.sessionId === state.activeSessionId)
      )
      .map((x) => x.targetId)
  );
  return state.browserTabs.flatMap((tab) => {
    if (!owned.has(tab.tabId) || tab.blockedReason || tab.failure) return [];
    const url = browserReference(tab.url);
    if (!url) return [];
    return [
      reference("browser", tab.tabId, browserLabel(tab.title, url), {
        detail: url,
        text: "Browser tab: " + url,
      }),
    ];
  });
}

function agentRefs(state: StaveState) {
  const live = state.subagentsBySession[state.activeSessionId] ?? [];
  return [
    ...live
      .filter((x) => ["running", "waiting_approval"].includes(x.status))
      .map((x) =>
        reference("live", x.id, x.role || x.toolId, {
          detail: x.model,
          text: "Live agent: " + (x.role || x.toolId) + " (" + x.childSessionId + ")",
        })
      ),
    ...state.employees.map((x) =>
      reference("agent", x.id, x.name, {
        detail: x.role,
        text: "Agent: " + x.name + " (" + x.role + ")",
      })
    ),
    ...state.mcpServers
      .filter((x) => x.enabled)
      .map((x) =>
        reference("mcp", x.id, x.name, { detail: x.sourceType, text: "MCP server: " + x.name })
      ),
    ...state.plugins
      .filter((x) => x.enabled && x.installed)
      .map((x) =>
        reference("app", x.id, x.name, {
          detail: x.description,
          text: "App: " + x.name + " (" + x.id + ")",
        })
      ),
  ];
}

function skillItems(skills: readonly SkillInfo[]): MentionItem[] {
  return skills
    .filter((s) => s.enabled)
    .map((item) => ({ id: item.id, type: "skill", label: item.name, detail: item.desc }));
}
function score(entry: MentionItem, q: string) {
  if (!q) return 1;
  const label = entry.label.toLowerCase();
  if (label === q) return 100;
  if (label.startsWith(q)) return 80;
  if (label.includes(q)) return 60;
  const path = entry.detail.toLowerCase();
  if (path.includes(q)) return 40;
  if (entry.type !== "file" && entry.type !== "folder") return 0;
  return fuzzy(path, q);
}
function fuzzy(path: string, q: string) {
  let i = 0;
  for (const char of path) if (char === q[i]) i += 1;
  if (i === q.length) return 20;
  return 0;
}

function ranked(items: readonly MentionItem[], q: string) {
  return items
    .map((item) => ({ item, n: score(item, q) }))
    .filter((r) => r.n > 0)
    .toSorted((a, b) => b.n - a.n)
    .map((r) => r.item);
}

function projectFiles(state: StaveState, q: string) {
  const search = state.fileCatalog?.mention;
  if (search?.filter === q && search.status === "ready") return [...state.files, ...search.files];
  return state.files;
}

export function mentionItems(
  mention: TrailingMention,
  state: StaveState,
  t: TranslateFn,
  category?: MentionCategory
): MentionItem[] {
  const q = mention.query.toLowerCase();
  if (mention.trigger === "$") return ranked(skillItems(state.skills), q).slice(0, suggestionCount);
  const sections: MentionItem[] = categories.map((key) => ({
    id: "section:" + key,
    type: "category",
    category: key,
    label: t(categoryName[key]),
    detail: "",
  }));
  const files = fileRefs(projectFiles(state, q));
  if (!category && !q)
    return [...sections, ...files.filter((x) => x.type === "file").slice(0, defaultFiles)];
  const items = [...files, ...chatRefs(state), ...agentRefs(state), ...browserRefs(state)];
  if (category)
    return ranked(
      items.filter((x) => x.type === category),
      q
    ).slice(0, maximumResults);
  return [...ranked(items, q).slice(0, suggestionCount), ...ranked(sections, q)];
}
