import type { WorkspaceTabDescriptor } from "../types/workspace";
import type { StaveState } from "./types";
import type { WorkbenchTab } from "../types/workbench";

export const WORKSPACE_CHAT_HOME_TAB_ID = "workspace-chat";
export const WORKSPACE_NEW_TAB_KIND = "newtab";
export const MAX_CLOSED_TAB_UNDO_STACK = 20;

export function detachedTabId(sessionId: string, tabId: string): string {
  return JSON.stringify([sessionId, tabId]);
}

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

function retainedFocus(
  remaining: readonly WorkspaceTabDescriptor[],
  active: string | null,
  closed: WorkspaceTabDescriptor | null
) {
  const focus = [active, closed?.openerTabId].find((id) => id && hasTabId(remaining, id));
  if (focus) return focus;
  const position = closed?.order ?? Infinity;
  const right = remaining.find((tab) => tab.order > position);
  return right?.id ?? remaining.at(-1)?.id ?? null;
}

export function closeWorkspaceTabs(
  tabs: readonly WorkspaceTabDescriptor[],
  active: string | null,
  closing: ReadonlySet<string>
) {
  const closed = tabs.filter((tab) => closing.has(tab.id));
  const focused = closed.find((tab) => tab.id === active) ?? closed[0] ?? null;
  const remaining = tabs.filter((tab) => !closing.has(tab.id));
  return {
    tabs: reindexTabs(remaining),
    activeTabId: retainedFocus(remaining, active, focused),
    closed,
  };
}

export function closeWorkspaceTabWithOpenerFocus(
  tabs: readonly WorkspaceTabDescriptor[],
  activeTabId: string | null,
  closingId: string
): WorkspaceTabCloseResult {
  const result = closeWorkspaceTabs(tabs, activeTabId, new Set([closingId]));
  return {
    tabs: result.tabs,
    activeTabId: result.activeTabId,
    closedTab: result.closed[0] ?? null,
  };
}

export function promotePreviewTab(
  tabs: readonly WorkspaceTabDescriptor[],
  tabId: string
): readonly WorkspaceTabDescriptor[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.id !== tabId) return tab;
    if (!tab.isPreview) return tab;
    changed = true;
    return { ...tab, isPreview: false };
  });
  if (!changed) return tabs;
  return next;
}

export function upsertWorkspaceTabLocal(
  tabs: readonly WorkspaceTabDescriptor[],
  tab: WorkspaceTabDescriptor
): readonly WorkspaceTabDescriptor[] {
  let idx = tabs.findIndex((item) => item.id === tab.id);
  if (idx < 0 && tab.isPreview)
    idx = tabs.findIndex((item) => item.kind === tab.kind && item.isPreview && !item.pinned);
  if (idx < 0) return [...tabs, { ...tab, order: tabs.length }];
  return tabs.map((item, i) => {
    if (i !== idx) return item;
    if (item.id === tab.id && !item.isPreview && tab.isPreview) return item;
    if (item.id === tab.id && tab.turn)
      return {
        ...tab,
        order: i,
        pinned: tab.pinned ?? item.pinned,
        customTitle: tab.customTitle ?? item.customTitle,
        openerTabId: tab.openerTabId ?? item.openerTabId,
      };
    return { ...tab, order: i };
  });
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

function uniqueTabId(tabs: readonly WorkspaceTabDescriptor[], kind: WorkbenchTab) {
  const id = "tab-" + kind;
  if (hasTabId(tabs, id)) return id + "-" + crypto.randomUUID();
  return id;
}
export function ensureWorkspaceTabForWorkbench(
  tabs: readonly WorkspaceTabDescriptor[],
  tabKind: WorkbenchTab,
  activeProjectId: string | null
): {
  readonly tabs: readonly WorkspaceTabDescriptor[];
  readonly activeTabId: string;
} {
  const existing = tabs.find(
    (item) =>
      item.kind === tabKind &&
      !item.turn &&
      !item.lastTurn &&
      (tabKind !== "diff" || !item.targetId)
  );
  if (existing) {
    return { tabs, activeTabId: existing.id };
  }
  const created: WorkspaceTabDescriptor = {
    id: uniqueTabId(tabs, tabKind),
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

function launcherTab(
  projectId: string | null,
  order: number,
  openerTabId?: string
): WorkspaceTabDescriptor {
  return {
    id: "tab-new-" + crypto.randomUUID(),
    kind: WORKSPACE_NEW_TAB_KIND,
    title: WORKSPACE_NEW_TAB_KIND,
    order,
    projectId: projectId ?? undefined,
    openerTabId,
    isPreview: false,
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
  const created = launcherTab(activeProjectId, 0);
  return { tabs: [created], activeTabId: created.id };
}

export function insertNewTab(state: StaveState, afterId?: string) {
  if (state.activeTab !== "chat") return;
  const tabs = state.workspaceTabs;
  let order = tabs.length;
  if (afterId) {
    order = tabs.findIndex((tab) => tab.id === afterId) + 1;
    if (!order) return;
  }
  const opener = afterId ?? (state.activeWorkspaceTabId || undefined);
  const tab = launcherTab(state.activeProjectId, order, opener);
  return {
    workspaceTabs: reindexTabs([...tabs.slice(0, order), tab, ...tabs.slice(order)]),
    activeWorkspaceTabId: tab.id,
  };
}

export function isWorkspaceLauncher(tab?: WorkspaceTabDescriptor) {
  if (tab?.kind === WORKSPACE_NEW_TAB_KIND) return true;
  return tab?.kind === "browser" && !tab.targetId && !tab.initialUrl;
}

export function selectWorkspaceTabs(state: StaveState, tabId: string, replaceTabId?: string) {
  if (!replaceTabId) return state.workspaceTabs;
  if (replaceTabId !== state.activeWorkspaceTabId || tabId === replaceTabId) return;
  const current = state.workspaceTabs.find((tab) => tab.id === replaceTabId);
  if (
    !isWorkspaceLauncher(current) ||
    state.detachedTabIds.includes(detachedTabId(state.activeSessionId, replaceTabId))
  )
    return;
  return reindexTabs(state.workspaceTabs.filter((tab) => tab.id !== replaceTabId));
}

export function renameWorkspaceTab(
  tabs: readonly WorkspaceTabDescriptor[],
  tab: WorkspaceTabDescriptor,
  title: string
) {
  if (tab.kind === WORKSPACE_NEW_TAB_KIND) return tabs;
  return upsertWorkspaceTabLocal(tabs, { ...tab, customTitle: title, isPreview: false });
}
