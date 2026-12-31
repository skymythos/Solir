import { parseResolvedThreads } from "../types/threadPanel";
import { workbenchLimits, parseTabReview } from "../types/workspace";
import { loadShortcuts } from "./workspaceShortcuts";
import { removeDraft } from "./draftStorage";
import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "../types/workspace";
import type { PanelLayout, ViewStorage } from "./viewTypes";
import { parseWorkspaceLayoutMode } from "../types/workspaceLayout";
import { WORKSPACE_CHAT_HOME_TAB_ID } from "./workspaceTabs";
import { parseWorkbenchTab } from "../types/workbench";

function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  return value;
}

function isStoredTool(kind: string): boolean {
  if (kind === "terminal" || kind === "browser") return false;
  return parseWorkbenchTab(kind) !== null;
}

function tabLabel(value: Record<string, unknown>, kind: string) {
  return {
    title: optionalString(value.title) ?? kind,
    customTitle: optionalString(value.customTitle)?.slice(0, workbenchLimits.tabTitle),
  };
}
function parseTab(raw: unknown, order: number): WorkspaceTabDescriptor | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const id = optionalString(value.id);
  const kind = optionalString(value.kind);
  if (!id || id === WORKSPACE_CHAT_HOME_TAB_ID || !kind || value.isPreview) return null;
  const targetId = optionalString(value.targetId);
  const review = parseTabReview(value, kind);
  if (!review) return null;
  if (!isStoredTool(kind)) return null;
  return {
    id,
    kind,
    order,
    targetId,
    ...review,
    ...tabLabel(value, kind),
    openerTabId: optionalString(value.openerTabId),
    pinned: value.pinned === true,
    isPreview: false,
  };
}

function parseTabs(raw: unknown): readonly WorkspaceTabDescriptor[] {
  if (!Array.isArray(raw)) return [];
  const tabs: WorkspaceTabDescriptor[] = [];
  const ids = new Set<string>();
  for (const item of raw) {
    const tab = parseTab(item, tabs.length);
    if (!tab || ids.has(tab.id)) continue;
    ids.add(tab.id);
    tabs.push(tab);
  }
  return tabs;
}

export function durablePanel(raw: unknown): PanelLayout {
  const data = raw as Partial<PanelLayout> | null;
  const workspaceTabs = parseTabs(data?.workspaceTabs);
  let workspaceLayoutMode = parseWorkspaceLayoutMode(data?.workspaceLayoutMode) ?? "chat";
  if (!workspaceTabs.length) workspaceLayoutMode = "chat";
  const activeWorkspaceTabId = storedFocus(
    workspaceTabs,
    workspaceLayoutMode,
    data?.activeWorkspaceTabId
  );
  return {
    workspaceTabs,
    workspaceLayoutMode,
    activeWorkspaceTabId,
    summaryOpen: data?.summaryOpen === true,
    resolvedThreads: parseResolvedThreads(data?.resolvedThreads),
  };
}

function storedFocus(
  tabs: readonly WorkspaceTabDescriptor[],
  mode: WorkspaceLayoutMode,
  selected?: string
): string {
  if (mode === "full" && selected === WORKSPACE_CHAT_HOME_TAB_ID) return selected;
  if (selected && tabs.some((tab) => tab.id === selected)) return selected;
  return tabs[0]?.id ?? "";
}

function storageKey(windowId: string, key: string): string {
  return `solir.panel.v1:${windowId}:${key}`;
}

export function loadPanel(
  prefs: ViewStorage | undefined,
  key: string,
  summaryOpen = false
): PanelLayout {
  const raw = prefs?.storage.getString(storageKey(prefs.windowId, key));
  if (!raw) return durablePanel({ summaryOpen });
  try {
    return durablePanel(JSON.parse(raw));
  } catch {
    return durablePanel(null);
  }
}

export function removePanel(prefs: ViewStorage, key: string) {
  prefs.storage.remove(storageKey(prefs.windowId, key));
  removeDraft(prefs, key);
}

export function savePanel(prefs: ViewStorage, key: string, layout: PanelLayout): void {
  const encoded = JSON.stringify(durablePanel(layout));
  const name = storageKey(prefs.windowId, key);
  if (prefs.storage.getString(name) !== encoded) prefs.storage.setString(name, encoded);
}

export const PANEL_LIMITS = {
  left: { min: 240, max: 520, initial: 240 },
  summary: { min: 260, max: 1280, initial: 320 },
  right: { min: 320, max: 1000, initial: 580 },
} as const;

export function panelWidth(side: keyof typeof PANEL_LIMITS, width: number): number {
  const { min, max, initial } = PANEL_LIMITS[side];
  if (!Number.isFinite(width)) return initial;
  return Math.min(max, Math.max(min, Math.round(width)));
}

function readWidth(prefs: ViewStorage | undefined, side: keyof typeof PANEL_LIMITS) {
  const raw = prefs?.storage.getString(storageKey(prefs.windowId, side));
  if (!raw) return PANEL_LIMITS[side].initial;
  return panelWidth(side, Number(raw));
}

export function initialWindowPreferences(prefs?: ViewStorage) {
  return {
    sidebarWidth: readWidth(prefs, "left"),
    summaryWidth: readWidth(prefs, "summary"),
    workbenchWidth: readWidth(prefs, "right"),
    workspaceShortcuts: loadShortcuts(prefs),
  };
}

export function saveWidth(
  prefs: ViewStorage | undefined,
  side: keyof typeof PANEL_LIMITS,
  value: number
) {
  const width = panelWidth(side, value);
  prefs?.storage.setString(storageKey(prefs.windowId, side), String(width));
  if (side === "left") return { sidebarWidth: width };
  if (side === "summary") return { summaryWidth: width };
  return { workbenchWidth: width };
}

export function panelChanged(prev: PanelLayout, next: PanelLayout): boolean {
  return (
    prev.summaryOpen !== next.summaryOpen ||
    prev.resolvedThreads !== next.resolvedThreads ||
    prev.workspaceTabs !== next.workspaceTabs ||
    prev.activeWorkspaceTabId !== next.activeWorkspaceTabId ||
    prev.workspaceLayoutMode !== next.workspaceLayoutMode
  );
}
