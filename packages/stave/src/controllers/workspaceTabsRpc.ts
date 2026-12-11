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
import {
  parseWorkspaceLayoutMode,
  resolveWorkbenchSyncForTab,
  WORKSPACE_CHAT_HOME_TAB_ID,
} from "../state/store";
import type { ControllerContext } from "./types";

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

export function applyServerTabsState(ctx: ControllerContext, res: PbWorkspaceTabsState): void {
  const prev = ctx.store.getState();
  const nextTabs = res.tabs.map(mapWorkspaceTab);
  const nextMode = parseWorkspaceLayoutMode(res.layoutMode) ?? prev.workspaceLayoutMode;
  const syncPatch = resolveWorkbenchSyncForTab(
    nextTabs,
    res.activeTabId,
    nextMode,
    prev.workbenchTab
  );
  ctx.store.setState({
    workspaceTabs: nextTabs,
    activeWorkspaceTabId: res.activeTabId,
    workspaceLayoutMode: nextMode,
    workbenchOpen: nextMode !== "chat",
    ...syncPatch,
  });
}

export function persistTabUpsert(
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

export function persistLayoutModeOnly(ctx: ControllerContext, mode: WorkspaceLayoutMode): void {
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

export function persistTabSelect(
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

export function persistTabCloseWithFocus(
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

export function persistTabReorder(ctx: ControllerContext, tabIds: readonly string[]): void {
  void ctx.clef
    .call({
      op: ClefOp.WORKSPACE_TAB_REORDER,
      reqSchema: ReorderWorkspaceTabsRequestSchema,
      reqInit: { tabIds: [...tabIds] },
      resSchema: WorkspaceTabsStateSchema,
    })
    .then((res) => applyServerTabsState(ctx, res))
    .catch(() => null);
}
