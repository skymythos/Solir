import {
  canCloseInGroup,
  pushClosedTabUndo,
  WORKSPACE_CHAT_HOME_TAB_ID,
  type StaveState,
} from "../state/store";
import { closeWorkspaceTabs } from "../state/workspaceTabs";
import type { ControllerContext } from "./types";

export function closeMany(ctx: ControllerContext, viewKey: string, tabIds: readonly string[]) {
  const state = ctx.store.getState();
  if (viewKey !== state.sessionViewKey || !state.workbenchOpen) return;
  const requested = new Set(tabIds);
  const tabs = state.workspaceTabs.filter(
    (tab) => requested.has(tab.id) && canCloseInGroup(state, tab)
  );
  commitClose(ctx, state, new Set(tabs.map((t) => t.id)));
}

export function commitClose(ctx: ControllerContext, prev: StaveState, ids: ReadonlySet<string>) {
  const result = closeWorkspaceTabs(prev.workspaceTabs, prev.activeWorkspaceTabId, ids);
  if (!result.closed.length) return;
  const documents = new Map(prev.documents);
  for (const tabId of ids) documents.delete(tabId);
  let mode = prev.workspaceLayoutMode;
  let active = result.activeTabId ?? "";
  if (!active) mode = "chat";
  if (mode === "full" && prev.activeWorkspaceTabId === WORKSPACE_CHAT_HOME_TAB_ID)
    active = WORKSPACE_CHAT_HOME_TAB_ID;
  ctx.store.setState({
    documents,
    workspaceTabs: result.tabs,
    activeWorkspaceTabId: active,
    workspaceLayoutMode: mode,
    closedTabUndoStack: result.closed.reduceRight(pushClosedTabUndo, prev.closedTabUndoStack),
  });
}
