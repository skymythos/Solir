import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "@solir/protocol";
import type { ParsedIntentRegistry } from "../intents";
import {
  closeWorkspaceTabWithOpenerFocus,
  cycleWorkspaceLayoutMode,
  cycleWorkspaceTabFocus,
  ensureInitialNewTab,
  popClosedTabUndo,
  promotePreviewTab,
  pushClosedTabUndo,
  reorderWorkspaceTabsLocal,
  resolveWorkbenchSyncForTab,
  upsertWorkspaceTabLocal,
  WORKSPACE_CHAT_HOME_TAB_ID,
} from "../state/store";
import type { ControllerContext } from "./types";
import {
  persistLayoutModeOnly,
  persistTabCloseWithFocus,
  persistTabReorder,
  persistTabSelect,
  persistTabUpsert,
} from "./workspaceTabsRpc";

type WorkspaceTabHandlers = Pick<
  ParsedIntentRegistry,
  | "workspaceTab.upsert"
  | "workspaceTab.close"
  | "workspaceTab.select"
  | "workspaceTab.reorder"
  | "workspaceTab.promote"
  | "workspaceTab.undoClose"
  | "workspaceTab.cycleFocus"
  | "workspace.setLayoutMode"
  | "workspace.cycleLayoutMode"
  | "workspace.setFullComposerCollapsed"
>;

function applyLayoutMode(ctx: ControllerContext, mode: WorkspaceLayoutMode): void {
  const state = ctx.store.getState();
  let nextTabs = state.workspaceTabs;
  let nextActiveTabId = state.activeWorkspaceTabId;
  if (mode !== "chat") {
    const ensured = ensureInitialNewTab(
      state.workspaceTabs,
      state.activeWorkspaceTabId,
      state.activeProjectId
    );
    nextTabs = ensured.tabs;
    nextActiveTabId = ensured.activeTabId;
  }
  const syncPatch = resolveWorkbenchSyncForTab(nextTabs, nextActiveTabId, mode, state.workbenchTab);
  ctx.store.setState({
    workspaceTabs: nextTabs,
    workspaceLayoutMode: mode,
    workbenchOpen: mode !== "chat",
    activeWorkspaceTabId: nextActiveTabId,
    ...syncPatch,
  });
  persistLayoutModeOnly(ctx, mode);
}

function resolveUpsertLayoutMode(
  prevMode: WorkspaceLayoutMode,
  activate: boolean,
  explicitMode?: WorkspaceLayoutMode
): WorkspaceLayoutMode {
  if (explicitMode) return explicitMode;
  if (activate && prevMode === "chat") return "split";
  return prevMode;
}

function handleUpsertTab(
  ctx: ControllerContext,
  tab: WorkspaceTabDescriptor,
  activate: boolean,
  layoutMode?: WorkspaceLayoutMode
): void {
  const prev = ctx.store.getState();
  const nextTabs = upsertWorkspaceTabLocal(prev.workspaceTabs, tab);
  let nextActive = prev.activeWorkspaceTabId;
  if (activate || !nextActive) nextActive = tab.id;
  const nextMode = resolveUpsertLayoutMode(prev.workspaceLayoutMode, activate, layoutMode);
  const syncPatch = resolveWorkbenchSyncForTab(nextTabs, nextActive, nextMode, prev.workbenchTab);
  ctx.store.setState({
    workspaceTabs: nextTabs,
    activeWorkspaceTabId: nextActive,
    workspaceLayoutMode: nextMode,
    workbenchOpen: nextMode !== "chat",
    ...syncPatch,
  });
  let persistedLayoutMode = layoutMode;
  if (!persistedLayoutMode && (activate || nextMode !== prev.workspaceLayoutMode)) {
    persistedLayoutMode = nextMode;
  }
  persistTabUpsert(ctx, tab, activate, persistedLayoutMode);
}

function handleCloseTab(ctx: ControllerContext, tabId: string): void {
  if (tabId === WORKSPACE_CHAT_HOME_TAB_ID) return;
  const prev = ctx.store.getState();
  const result = closeWorkspaceTabWithOpenerFocus(
    prev.workspaceTabs,
    prev.activeWorkspaceTabId || null,
    tabId
  );
  let nextActive = result.activeTabId ?? "";
  let nextMode = prev.workspaceLayoutMode;
  if (
    !nextActive &&
    (prev.workspaceLayoutMode === "full" || prev.workspaceLayoutMode === "split")
  ) {
    nextMode = "chat";
    nextActive = "";
  }
  const syncPatch = resolveWorkbenchSyncForTab(
    result.tabs,
    nextActive,
    nextMode,
    prev.workbenchTab
  );
  ctx.store.setState({
    workspaceTabs: result.tabs,
    activeWorkspaceTabId: nextActive,
    workspaceLayoutMode: nextMode,
    workbenchOpen: nextMode !== "chat",
    closedTabUndoStack: pushClosedTabUndo(prev.closedTabUndoStack, result.closedTab),
    ...syncPatch,
  });
  persistTabCloseWithFocus(ctx, tabId, result.activeTabId);
  if (nextMode !== prev.workspaceLayoutMode) {
    persistLayoutModeOnly(ctx, nextMode);
  }
}

function handlePromoteTab(ctx: ControllerContext, tabId: string): void {
  const prev = ctx.store.getState();
  const nextTabs = promotePreviewTab(prev.workspaceTabs, tabId);
  if (nextTabs === prev.workspaceTabs) return;
  const promoted = nextTabs.find((item) => item.id === tabId);
  ctx.store.setState({ workspaceTabs: nextTabs });
  if (promoted) persistTabUpsert(ctx, promoted, prev.activeWorkspaceTabId === tabId);
}

function handleUndoClose(ctx: ControllerContext): void {
  const prev = ctx.store.getState();
  const { restored, stack } = popClosedTabUndo(prev.closedTabUndoStack);
  if (!restored) return;
  const nextTabs = upsertWorkspaceTabLocal(prev.workspaceTabs, restored);
  const syncPatch = resolveWorkbenchSyncForTab(
    nextTabs,
    restored.id,
    prev.workspaceLayoutMode,
    prev.workbenchTab
  );
  ctx.store.setState({
    workspaceTabs: nextTabs,
    activeWorkspaceTabId: restored.id,
    closedTabUndoStack: stack,
    ...syncPatch,
  });
  persistTabUpsert(ctx, restored, true);
}

function handleCycleFocus(ctx: ControllerContext, direction: "prev" | "next"): void {
  const prev = ctx.store.getState();
  const ids = prev.workspaceTabs.map((item) => item.id);
  let focusIds: readonly string[] = ids;
  if (prev.workspaceLayoutMode === "full") {
    focusIds = [WORKSPACE_CHAT_HOME_TAB_ID, ...ids];
  }
  const nextId = cycleWorkspaceTabFocus(focusIds, prev.activeWorkspaceTabId, direction);
  if (!nextId) return;
  const syncPatch = resolveWorkbenchSyncForTab(
    prev.workspaceTabs,
    nextId,
    prev.workspaceLayoutMode,
    prev.workbenchTab
  );
  ctx.store.setState({ activeWorkspaceTabId: nextId, ...syncPatch });
  persistTabSelect(ctx, nextId);
}

export function createWorkspaceTabHandlers(ctx: ControllerContext): WorkspaceTabHandlers {
  return {
    "workspaceTab.upsert": (intent) =>
      handleUpsertTab(ctx, intent.tab, intent.activate, intent.layoutMode),
    "workspaceTab.close": (intent) => handleCloseTab(ctx, intent.tabId),
    "workspaceTab.select": (intent) => {
      const prev = ctx.store.getState();
      const nextMode = intent.layoutMode ?? prev.workspaceLayoutMode;
      const syncPatch = resolveWorkbenchSyncForTab(
        prev.workspaceTabs,
        intent.tabId,
        nextMode,
        prev.workbenchTab
      );
      ctx.store.setState({
        activeWorkspaceTabId: intent.tabId,
        workspaceLayoutMode: nextMode,
        workbenchOpen: nextMode !== "chat",
        ...syncPatch,
      });
      persistTabSelect(ctx, intent.tabId, intent.layoutMode);
    },
    "workspaceTab.reorder": (intent) => {
      const nextTabs = reorderWorkspaceTabsLocal(ctx.store.getState().workspaceTabs, intent.tabIds);
      ctx.store.setState({ workspaceTabs: nextTabs });
      persistTabReorder(ctx, intent.tabIds);
    },
    "workspaceTab.promote": (intent) => handlePromoteTab(ctx, intent.tabId),
    "workspaceTab.undoClose": () => handleUndoClose(ctx),
    "workspaceTab.cycleFocus": (intent) => handleCycleFocus(ctx, intent.direction),
    "workspace.setLayoutMode": (intent) => applyLayoutMode(ctx, intent.mode),
    "workspace.cycleLayoutMode": () =>
      applyLayoutMode(ctx, cycleWorkspaceLayoutMode(ctx.store.getState().workspaceLayoutMode)),
    "workspace.setFullComposerCollapsed": (intent) =>
      ctx.store.setState({ fullComposerCollapsed: intent.collapsed }),
  };
}
