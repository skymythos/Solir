import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "@solir/protocol";
import type { WorkbenchTab } from "./types";

export const WORKSPACE_CHAT_HOME_TAB_ID = "workspace-chat";
export const WORKSPACE_NEW_TAB_KIND = "newtab";
export const MAX_CLOSED_TAB_UNDO_STACK = 20;

export interface WorkspaceTabCloseResult {
  readonly tabs: readonly WorkspaceTabDescriptor[];
  readonly activeTabId: string | null;
  readonly closedTab: WorkspaceTabDescriptor | null;
}

function reindexTabs(tabs: readonly WorkspaceTabDescriptor[]): readonly WorkspaceTabDescriptor[] {
  return tabs.map((tab, order) => {
    if (tab.order === order) return tab;
    return { ...tab, order };
  });
}

function hasTabId(tabs: readonly WorkspaceTabDescriptor[], tabId: string): boolean {
  return tabs.some((tab) => tab.id === tabId);
}

function fallbackFocusTabId(
  remaining: readonly WorkspaceTabDescriptor[],
  closingIdx: number
): string | null {
  if (remaining.length === 0) return null;
  const rightNeighbor = remaining[closingIdx];
  if (rightNeighbor) return rightNeighbor.id;
  const leftNeighbor = remaining[closingIdx - 1];
  if (leftNeighbor) return leftNeighbor.id;
  return remaining[0]?.id ?? null;
}

function pickOpenerOrFallback(
  tabs: readonly WorkspaceTabDescriptor[],
  remaining: readonly WorkspaceTabDescriptor[],
  closingId: string
): string | null {
  const closingIdx = tabs.findIndex((tab) => tab.id === closingId);
  if (closingIdx >= 0) {
    const closed = tabs[closingIdx];
    if (closed?.openerTabId && hasTabId(remaining, closed.openerTabId)) {
      return closed.openerTabId;
    }
    return fallbackFocusTabId(remaining, closingIdx);
  }
  return fallbackFocusTabId(remaining, remaining.length);
}

function resolveCloseFocus(
  tabs: readonly WorkspaceTabDescriptor[],
  activeTabId: string | null,
  closingId: string
): string | null {
  const remaining = tabs.filter((tab) => tab.id !== closingId);
  if (remaining.length === 0) return null;
  if (activeTabId && activeTabId !== closingId && hasTabId(remaining, activeTabId)) {
    return activeTabId;
  }
  return pickOpenerOrFallback(tabs, remaining, closingId);
}

export function closeWorkspaceTabWithOpenerFocus(
  tabs: readonly WorkspaceTabDescriptor[],
  activeTabId: string | null,
  closingId: string
): WorkspaceTabCloseResult {
  const closedTab = tabs.find((tab) => tab.id === closingId) ?? null;
  const remaining = reindexTabs(tabs.filter((tab) => tab.id !== closingId));
  const nextActiveTabId = resolveCloseFocus(tabs, activeTabId, closingId);
  return {
    tabs: remaining,
    activeTabId: nextActiveTabId,
    closedTab,
  };
}

export function promotePreviewTab(
  tabs: readonly WorkspaceTabDescriptor[],
  tabId: string
): readonly WorkspaceTabDescriptor[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    if (!tab.isPreview && tab.pinned) return tab;
    changed = true;
    return { ...tab, isPreview: false, pinned: true };
  });
  if (!changed) return tabs;
  return next;
}

export function upsertWorkspaceTabLocal(
  tabs: readonly WorkspaceTabDescriptor[],
  tab: WorkspaceTabDescriptor
): readonly WorkspaceTabDescriptor[] {
  const idx = tabs.findIndex((item) => item.id === tab.id);
  if (idx >= 0) {
    const updated = tabs.map((item, i) => {
      if (i !== idx) return item;
      return { ...tab, order: i };
    });
    return updated;
  }
  return [...tabs, { ...tab, order: tabs.length }];
}

export function reorderWorkspaceTabsLocal(
  tabs: readonly WorkspaceTabDescriptor[],
  tabIds: readonly string[]
): readonly WorkspaceTabDescriptor[] {
  const byId = new Map<string, WorkspaceTabDescriptor>();
  for (const tab of tabs) {
    byId.set(tab.id, tab);
  }
  const seen = new Set<string>();
  const ordered: WorkspaceTabDescriptor[] = [];
  for (const id of tabIds) {
    const found = byId.get(id);
    if (!found || seen.has(id)) continue;
    seen.add(id);
    ordered.push({ ...found, order: ordered.length });
  }
  for (const tab of tabs) {
    if (seen.has(tab.id)) continue;
    ordered.push({ ...tab, order: ordered.length });
  }
  return ordered;
}

export function pushClosedTabUndo(
  stack: readonly WorkspaceTabDescriptor[],
  closedTab: WorkspaceTabDescriptor | null
): readonly WorkspaceTabDescriptor[] {
  if (!closedTab) return stack;
  const filtered = stack.filter((item) => item.id !== closedTab.id);
  const next = [...filtered, closedTab];
  if (next.length <= MAX_CLOSED_TAB_UNDO_STACK) return next;
  return next.slice(next.length - MAX_CLOSED_TAB_UNDO_STACK);
}

export function popClosedTabUndo(stack: readonly WorkspaceTabDescriptor[]): {
  readonly restored: WorkspaceTabDescriptor | null;
  readonly stack: readonly WorkspaceTabDescriptor[];
} {
  if (stack.length === 0) {
    return { restored: null, stack };
  }
  const restored = stack[stack.length - 1] ?? null;
  return { restored, stack: stack.slice(0, -1) };
}

export function parseWorkspaceLayoutMode(raw: unknown): WorkspaceLayoutMode | null {
  if (raw === "chat" || raw === "split" || raw === "full") return raw;
  return null;
}

const NEXT_LAYOUT_MODE: Readonly<Record<WorkspaceLayoutMode, WorkspaceLayoutMode>> = {
  chat: "split",
  split: "full",
  full: "chat",
};

export function cycleWorkspaceLayoutMode(current: WorkspaceLayoutMode): WorkspaceLayoutMode {
  return NEXT_LAYOUT_MODE[current];
}

export function cycleWorkspaceTabFocus(
  tabIds: readonly string[],
  activeTabId: string,
  direction: "prev" | "next"
): string | null {
  if (tabIds.length === 0) return null;
  const idx = tabIds.indexOf(activeTabId);
  if (idx < 0) return tabIds[0] ?? null;
  let offset = 1;
  if (direction === "prev") offset = -1;
  const nextIdx = (idx + offset + tabIds.length) % tabIds.length;
  return tabIds[nextIdx] ?? null;
}

const WORKSPACE_KIND_TO_WORKBENCH_TAB: Readonly<Record<string, WorkbenchTab>> = {
  diff: "diff",
  files: "files",
  tasks: "tasks",
  approvals: "tasks",
  p2p: "p2p",
  terminal: "terminal",
  browser: "browser",
  threads: "threads",
  sidechat: "sidechat",
};

export function ensureWorkspaceTabForWorkbench(
  tabs: readonly WorkspaceTabDescriptor[],
  tabKind: WorkbenchTab,
  activeProjectId: string | null
): {
  readonly tabs: readonly WorkspaceTabDescriptor[];
  readonly activeTabId: string;
} {
  const existing = tabs.find((item) => item.kind === tabKind);
  if (existing) {
    return { tabs, activeTabId: existing.id };
  }
  const created: WorkspaceTabDescriptor = {
    id: `tab-${tabKind}`,
    kind: tabKind,
    title: tabKind,
    projectId: activeProjectId ?? undefined,
    order: tabs.length,
    isPreview: false,
  };
  return {
    tabs: [...tabs, created],
    activeTabId: created.id,
  };
}

export function ensureInitialNewTab(
  tabs: readonly WorkspaceTabDescriptor[],
  activeTabId: string,
  activeProjectId: string | null
): {
  readonly tabs: readonly WorkspaceTabDescriptor[];
  readonly activeTabId: string;
} {
  if (tabs.length > 0) {
    const valid = tabs.some((item) => item.id === activeTabId);
    if (valid) return { tabs, activeTabId };
    return { tabs, activeTabId: tabs[0]?.id ?? "" };
  }
  const created: WorkspaceTabDescriptor = {
    id: "tab-new-1",
    kind: WORKSPACE_NEW_TAB_KIND,
    title: "New Tab",
    projectId: activeProjectId ?? undefined,
    order: 0,
    isPreview: false,
  };
  return { tabs: [created], activeTabId: created.id };
}

export function resolveWorkbenchSyncForTab(
  tabs: readonly WorkspaceTabDescriptor[],
  activeTabId: string,
  layoutMode: WorkspaceLayoutMode,
  fallbackTab: WorkbenchTab
): { readonly workbenchTab: WorkbenchTab; readonly sideChatOpen: boolean } {
  if (!activeTabId || activeTabId === WORKSPACE_CHAT_HOME_TAB_ID) {
    let nextTab = fallbackTab;
    if (nextTab === "sidechat") nextTab = "diff";
    return { workbenchTab: nextTab, sideChatOpen: false };
  }
  const active = tabs.find((item) => item.id === activeTabId);
  if (!active) {
    let nextTab = fallbackTab;
    if (nextTab === "sidechat") nextTab = "diff";
    return { workbenchTab: nextTab, sideChatOpen: false };
  }
  const mapped = WORKSPACE_KIND_TO_WORKBENCH_TAB[active.kind] ?? fallbackTab;
  return {
    workbenchTab: mapped,
    sideChatOpen: layoutMode === "split" && mapped === "sidechat",
  };
}
