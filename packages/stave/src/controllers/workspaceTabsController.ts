import {
  ClefOp,
  CloseWorkspaceTabRequestSchema,
  ReorderWorkspaceTabsRequestSchema,
  SelectWorkspaceTabRequestSchema,
  UpsertWorkspaceTabRequestSchema,
  WorkspaceTabsStateSchema,
  type PbWorkspaceTabsState,
  type WorkspaceLayoutMode,
  type WorkspaceTabDescriptor,
} from "@solir/protocol";
import { mapWorkspaceTab } from "../clef/catalogMappers";
import type { ParsedIntentRegistry } from "../intents";
import {
  closeWorkspaceTabWithOpenerFocus,
  cycleWorkspaceLayoutMode,
  cycleWorkspaceTabFocus,
  parseWorkspaceLayoutMode,
  popClosedTabUndo,
  promotePreviewTab,
  pushClosedTabUndo,
  reorderWorkspaceTabsLocal,
  upsertWorkspaceTabLocal,
  WORKSPACE_CHAT_HOME_TAB_ID,
} from "../state/store";
import type { ControllerContext } from "./types";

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

function toPbTabInit(tab: WorkspaceTabDescriptor) {
  return {
    id: tab.id,
    kind: tab.kind,
    title: tab.title,
    targetId: tab.targetId ?? "",
    projectId: tab.projectId ?? "",
    sessionId: tab.sessionId ?? "",
    pinned: Boolean(tab.pinned),
    order: tab.order,
    isPreview: Boolean(tab.isPreview),
    openerTabId: tab.openerTabId ?? "",
  };
}

function applyServerTabsState(ctx: ControllerContext, res: PbWorkspaceTabsState): void {
  const prev = ctx.store.getState();
  const nextMode = parseWorkspaceLayoutMode(res.layoutMode) ?? prev.workspaceLayoutMode;
  ctx.store.setState({
    workspaceTabs: res.tabs.map(mapWorkspaceTab),
    activeWorkspaceTabId: res.activeTabId,
    workspaceLayoutMode: nextMode,
    workbenchOpen: nextMode !== "chat",
  });
}

function persistTabUpsert(
  ctx: ControllerContext,
  tab: WorkspaceTabDescriptor,
  activate: boolean,
  layoutMode?: WorkspaceLayoutMode
): void {
  void ctx.clef
    .call({
      op: ClefOp.WORKSPACE_TAB_UPSERT,
      reqSchema: UpsertWorkspaceTabRequestSchema,
      reqInit: { tab: toPbTabInit(tab), activate, layoutMode: layoutMode ?? "" },
      resSchema: WorkspaceTabsStateSchema,
    })
    .then((res) => applyServerTabsState(ctx, res))
    .catch(() => null);
}

function persistLayoutModeOnly(ctx: ControllerContext, mode: WorkspaceLayoutMode): void {
  void ctx.clef
    .call({
      op: ClefOp.WORKSPACE_TAB_UPSERT,
      reqSchema: UpsertWorkspaceTabRequestSchema,
      reqInit: { layoutMode: mode },
      resSchema: WorkspaceTabsStateSchema,
    })
    .then((res) => applyServerTabsState(ctx, res))
    .catch(() => null);
}

function persistTabSelect(
  ctx: ControllerContext,
  tabId: string,
  layoutMode?: WorkspaceLayoutMode
): void {
  if (tabId === WORKSPACE_CHAT_HOME_TAB_ID) {
    if (layoutMode) persistLayoutModeOnly(ctx, layoutMode);
    return;
  }
  void ctx.clef
    .call({
      op: ClefOp.WORKSPACE_TAB_SELECT,
      reqSchema: SelectWorkspaceTabRequestSchema,
      reqInit: { tabId, layoutMode: layoutMode ?? "" },
      resSchema: WorkspaceTabsStateSchema,
    })
    .then((res) => applyServerTabsState(ctx, res))
    .catch(() => null);
}

function persistTabCloseWithFocus(
  ctx: ControllerContext,
  closingId: string,
  expectedActiveId: string | null
): void {
  void ctx.clef
    .call({
      op: ClefOp.WORKSPACE_TAB_CLOSE,
      reqSchema: CloseWorkspaceTabRequestSchema,
      reqInit: { tabId: closingId },
      resSchema: WorkspaceTabsStateSchema,
    })
    .then((res) => {
      if (expectedActiveId && res.activeTabId !== expectedActiveId) {
        persistTabSelect(ctx, expectedActiveId);
        return;
      }
      applyServerTabsState(ctx, res);
    })
    .catch(() => null);
}

function applyLayoutMode(ctx: ControllerContext, mode: WorkspaceLayoutMode): void {
  const state = ctx.store.getState();
  let nextActiveTabId = state.activeWorkspaceTabId;
  if (mode === "full" && !nextActiveTabId) {
    nextActiveTabId = state.workspaceTabs[0]?.id ?? WORKSPACE_CHAT_HOME_TAB_ID;
  }
  ctx.store.setState({
    workspaceLayoutMode: mode,
    workbenchOpen: mode !== "chat",
    sideChatOpen: false,
    activeWorkspaceTabId: nextActiveTabId,
  });
  persistLayoutModeOnly(ctx, mode);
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
  const nextMode = layoutMode ?? prev.workspaceLayoutMode;
  ctx.store.setState({
    workspaceTabs: nextTabs,
    activeWorkspaceTabId: nextActive,
    workspaceLayoutMode: nextMode,
    workbenchOpen: nextMode !== "chat",
  });
  persistTabUpsert(ctx, tab, activate, layoutMode);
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
  if (!nextActive && prev.workspaceLayoutMode === "full") {
    nextActive = WORKSPACE_CHAT_HOME_TAB_ID;
  }
  ctx.store.setState({
    workspaceTabs: result.tabs,
    activeWorkspaceTabId: nextActive,
    closedTabUndoStack: pushClosedTabUndo(prev.closedTabUndoStack, result.closedTab),
  });
  persistTabCloseWithFocus(ctx, tabId, result.activeTabId);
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
  ctx.store.setState({
    workspaceTabs: upsertWorkspaceTabLocal(prev.workspaceTabs, restored),
    activeWorkspaceTabId: restored.id,
    closedTabUndoStack: stack,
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
  ctx.store.setState({ activeWorkspaceTabId: nextId });
  persistTabSelect(ctx, nextId);
}

export function createWorkspaceTabHandlers(ctx: ControllerContext): WorkspaceTabHandlers {
  return {
    "workspaceTab.upsert": (intent) =>
      handleUpsertTab(ctx, intent.tab, intent.activate, intent.layoutMode),
    "workspaceTab.close": (intent) => handleCloseTab(ctx, intent.tabId),
    "workspaceTab.select": (intent) => {
      const nextMode = intent.layoutMode ?? ctx.store.getState().workspaceLayoutMode;
      ctx.store.setState({
        activeWorkspaceTabId: intent.tabId,
        workspaceLayoutMode: nextMode,
        workbenchOpen: nextMode !== "chat",
      });
      persistTabSelect(ctx, intent.tabId, intent.layoutMode);
    },
    "workspaceTab.reorder": (intent) => {
      const nextTabs = reorderWorkspaceTabsLocal(ctx.store.getState().workspaceTabs, intent.tabIds);
      ctx.store.setState({ workspaceTabs: nextTabs });
      void ctx.clef
        .call({
          op: ClefOp.WORKSPACE_TAB_REORDER,
          reqSchema: ReorderWorkspaceTabsRequestSchema,
          reqInit: { tabIds: [...intent.tabIds] },
          resSchema: WorkspaceTabsStateSchema,
        })
        .then((res) => applyServerTabsState(ctx, res))
        .catch(() => null);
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
