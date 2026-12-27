import {
  FileCode2,
  BookOpen,
  FolderOutput,
  GitPullRequest,
  Activity,
  FileDiff,
  GitBranch,
  Globe,
  MessageSquare,
  Plus,
  Puzzle,
  Radio,
  ShieldAlert,
  Terminal,
  type LucideIcon,
} from "lucide-react";
import {
  WORKSPACE_NEW_TAB_KIND,
  type WorkspaceTabDescriptor,
  type StaveState,
  type WorkbenchTab,
} from "@solir/stave";
import type { MessageKey, TranslateFn } from "../i18n";

const ambiguousSiblingCount = 2;

type ToolMeta = { readonly icon: LucideIcon; readonly key: MessageKey };

const TOOL_META = {
  [WORKSPACE_NEW_TAB_KIND]: { icon: Plus, key: "tabs.newTab" },
  sources: { icon: BookOpen, key: "activity.sources" },
  outputs: { icon: FolderOutput, key: "activity.outputs" },
  processes: { icon: Activity, key: "activity.processes" },
  "pull-request": { icon: GitPullRequest, key: "activity.pr" },
  diff: { icon: FileDiff, key: "tabs.diff" },
  files: { icon: FileCode2, key: "tabs.files" },
  "source-tree": { icon: FileCode2, key: "tabs.files" },
  "app-resource": { icon: Puzzle, key: "appFrame.title" },
  mcp: { icon: Puzzle, key: "sessionOverview.mcp" },
  tasks: { icon: ShieldAlert, key: "workbench.approvals" },
  p2p: { icon: Radio, key: "workbench.p2p" },
  terminal: { icon: Terminal, key: "tabs.terminal" },
  browser: { icon: Globe, key: "tabs.browser" },
  threads: { icon: GitBranch, key: "tabs.threads" },
  sidechat: { icon: MessageSquare, key: "tabs.sideChat" },
  plugin: { icon: Puzzle, key: "workbench.plugins" },
} satisfies Record<WorkbenchTab | typeof WORKSPACE_NEW_TAB_KIND, ToolMeta>;

export function tabMeta(kind: string): ToolMeta | undefined {
  if (!Object.hasOwn(TOOL_META, kind)) return undefined;
  return TOOL_META[kind as keyof typeof TOOL_META];
}

export function resolveTabLabel(
  tab: WorkspaceTabDescriptor,
  browserTitle: string | undefined,
  t: TranslateFn
) {
  if (tab.kind === WORKSPACE_NEW_TAB_KIND) return t("tabs.newTab");
  if (tab.customTitle) return tab.customTitle;
  if (tab.kind === "browser" && browserTitle) return browserTitle;
  const trimmed = tab.title.trim();
  if (trimmed && trimmed.toLowerCase() !== tab.kind.toLowerCase()) return trimmed;
  const meta = tabMeta(tab.kind);
  if (meta) return t(meta.key);
  return trimmed || tab.kind;
}

export interface WorkbenchTool {
  readonly id: string;
  readonly kind: WorkbenchTab;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly installedAt?: number;
}

export interface ToolActions {
  readonly onOpen: (tool: WorkbenchTool) => void;
  readonly onToggle: (id: string) => void;
}

export interface ShortcutList extends ToolActions {
  readonly tools: readonly WorkbenchTool[];
  readonly pins: ReadonlySet<string>;
  readonly newIds: ReadonlySet<string>;
}

export interface ShortcutOptions extends ShortcutList {
  readonly onCustomize: () => void;
  readonly canReset: boolean;
}

export function workbenchTools(
  t: TranslateFn,
  supportsBrowser: boolean,
  supportsPty: boolean,
  panels: readonly WorkbenchTool[]
): WorkbenchTool[] {
  const kinds: WorkbenchTab[] = ["sidechat", "diff"];
  if (supportsPty) kinds.push("terminal");
  kinds.push("files");
  if (supportsBrowser) kinds.push("browser");
  kinds.push("outputs", "sources", "processes", "pull-request", "tasks", "threads", "mcp", "p2p");
  const tools: WorkbenchTool[] = kinds.map((kind) => ({
    kind,
    id: kind,
    label: t(TOOL_META[kind].key),
    icon: TOOL_META[kind].icon,
  }));
  return [...tools, ...panels];
}

export function existingToolTab(tool: WorkbenchTool, tabs: StaveState["workspaceTabs"]) {
  if (tool.kind === "terminal" || tool.kind === "browser") return;
  let target: string | undefined;
  if (tool.kind === "plugin") target = tool.id;
  return tabs.find((tab) => tab.kind === tool.kind && tab.targetId === target);
}

interface WorkspaceTitles {
  readonly tabs: StaveState["workspaceTabs"];
  readonly browsers: StaveState["browserTabs"];
  readonly sideChatLabels?: ReadonlyMap<string, string>;
  readonly t: TranslateFn;
}
export function workspaceLabel(tab: WorkspaceTabDescriptor, titles: WorkspaceTitles) {
  const { tabs, browsers, t, sideChatLabels } = titles;
  if (tab.kind === "sidechat" && tab.targetId)
    return tab.customTitle || sideChatLabels?.get(tab.targetId) || t("tabs.sideChat");
  return toolLabel(tab, tabs, browsers, t);
}

function toolLabel(
  tab: WorkspaceTabDescriptor,
  tabs: StaveState["workspaceTabs"],
  browsers: StaveState["browserTabs"],
  t: TranslateFn
) {
  const page = browsers.find((b) => tab.kind === "browser" && b.tabId === tab.targetId);
  const label = resolveTabLabel(tab, page?.title || page?.url, t);
  if (
    tab.customTitle ||
    !["terminal", "sidechat"].includes(tab.kind) ||
    tab.title.toLowerCase() !== tab.kind
  )
    return label;
  const siblings = tabs.filter((item) => item.kind === tab.kind);
  if (siblings.length < ambiguousSiblingCount) return label;
  return label + " " + (siblings.indexOf(tab) + 1);
}
