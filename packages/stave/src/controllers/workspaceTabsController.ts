import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "../state/viewTypes";
import type { ParsedIntentRegistry } from "../intents";
import {
  closeWorkspaceTabWithOpenerFocus,
  cycleWorkspaceLayoutMode,
  cycleWorkspaceTabFocus,
  ensureInitialNewTab,
  ensureWorkspaceTabForWorkbench,
  detachedTabId,
  type WorkbenchTab,
  type StaveState,
  popClosedTabUndo,
  promotePreviewTab,
  pushClosedTabUndo,
  reorderWorkspaceTabsLocal,
  upsertWorkspaceTabLocal,
  WORKSPACE_CHAT_HOME_TAB_ID,
} from "../state/store";
import { updateSessionView } from "../state/sessionView";
import { protectedFile } from "../state/fileDocuments";
import { formatPromptWithQuote } from "./sendDraft";
import type { ControllerContext } from "./types";
type WorkspaceTabHandlers = Pick<
  ParsedIntentRegistry,
  | "workspaceTab.upsert"
  | "workspaceTab.close"
  | "workspaceTab.select"
  | "workspaceTab.reorder"
  | "workspaceTab.setPinned"
  | "workspaceTab.promote"
  | "workspaceTab.undoClose"
  | "workspaceTab.cycleFocus"
  | "workspace.setLayoutMode"
  | "workspace.cycleLayoutMode"
  | "workspace.setFullComposerCollapsed"
>;

function openMode(state: StaveState): WorkspaceLayoutMode {
  if (state.workspaceLayoutMode === "full") return "full";
  return "split";
}

function setPanel(ctx: ControllerContext, mode: WorkspaceLayoutMode, kind?: WorkbenchTab): void {
  const state = ctx.store.getState();
  if (mode === "chat") {
    ctx.store.setState({ workspaceLayoutMode: "chat", workbenchDrawerOpen: false });
    return;
  }
  let selection = ensureInitialNewTab(
    state.workspaceTabs,
    state.activeWorkspaceTabId,
    state.activeProjectId
  );
  if (kind)
    selection = ensureWorkspaceTabForWorkbench(state.workspaceTabs, kind, state.activeProjectId);
  ctx.store.setState({
    workspaceTabs: selection.tabs,
    activeWorkspaceTabId: selection.activeTabId,
    workspaceLayoutMode: mode,
    workbenchDrawerOpen: true,
  });
}

export function toggleWorkbench(ctx: ControllerContext, kind?: WorkbenchTab) {
  const state = ctx.store.getState();
  if (kind) return setPanel(ctx, openMode(state), kind);
  if (state.workbenchOpen && state.workspaceLayoutMode === "split") return setPanel(ctx, "chat");
  return setPanel(ctx, "split");
}

export function toggleSideChat(ctx: ControllerContext, quote?: string) {
  const state = ctx.store.getState();
  if (!quote && state.workbenchOpen && state.workbenchTab === "sidechat")
    return setPanel(ctx, "chat");
  if (quote)
    ctx.store.setState({
      sideChatDraft: formatPromptWithQuote(state.sideChatDraft, { text: quote }),
    });
  setPanel(ctx, "split", "sidechat");
}

function mayEditTab(state: StaveState, tab: WorkspaceTabDescriptor): boolean {
  if (tab.sessionId && tab.sessionId !== state.activeSessionId) return false;
  if (tab.projectId && state.activeProjectId && tab.projectId !== state.activeProjectId)
    return false;
  return !state.detachedTabIds.includes(detachedTabId(state.activeSessionId, tab.id));
}

function upsertTab(
  ctx: ControllerContext,
  tab: WorkspaceTabDescriptor,
  activate: boolean,
  mode?: WorkspaceLayoutMode
) {
  const state = ctx.store.getState();
  if (!mayEditTab(state, tab) || protectedFile(state, tab.id)) return;
  const workspaceTabs = upsertWorkspaceTabLocal(state.workspaceTabs, tab);
  let activeWorkspaceTabId = state.activeWorkspaceTabId || tab.id;
  let workspaceLayoutMode = state.workspaceLayoutMode;
  if (activate) {
    activeWorkspaceTabId = tab.id;
    workspaceLayoutMode = openMode(state);
  }
  ctx.store.setState({
    workspaceTabs,
    activeWorkspaceTabId,
    workspaceLayoutMode: mode ?? workspaceLayoutMode,
    workbenchDrawerOpen: activate || state.workbenchDrawerOpen,
  });
}

function closeTab(ctx: ControllerContext, tabId: string) {
  const prev = ctx.store.getState();
  if (
    tabId === WORKSPACE_CHAT_HOME_TAB_ID ||
    prev.detachedTabIds.includes(detachedTabId(prev.activeSessionId, tabId))
  )
    return;
  if (protectedFile(prev, tabId)) {
    selectTab(ctx, tabId);
    ctx.showToast(ctx.i18n.t("web:files.finishEditing"));
    return;
  }
  const result = closeWorkspaceTabWithOpenerFocus(
    prev.workspaceTabs,
    prev.activeWorkspaceTabId || null,
    tabId
  );
  if (!result.closedTab) return;
  const documents = new Map(prev.documents);
  documents.delete(tabId);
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
    closedTabUndoStack: pushClosedTabUndo(prev.closedTabUndoStack, result.closedTab),
  });
}

function undoClose(ctx: ControllerContext) {
  const prev = ctx.store.getState();
  const { restored, stack } = popClosedTabUndo(prev.closedTabUndoStack);
  if (!restored) return;
  const existing = prev.workspaceTabs.find((tab) => tab.id === restored.id);
  const tabs = upsertWorkspaceTabLocal(
    prev.workspaceTabs,
    existing ?? { ...restored, isPreview: false }
  );
  ctx.store.setState({
    workspaceTabs: tabs,
    activeWorkspaceTabId: restored.id,
    closedTabUndoStack: stack,
    workspaceLayoutMode: openMode(prev),
    workbenchDrawerOpen: true,
  });
}

function selectTab(ctx: ControllerContext, tabId: string, mode?: WorkspaceLayoutMode) {
  const state = ctx.store.getState();
  const nextMode = mode ?? openMode(state);
  const home = tabId === WORKSPACE_CHAT_HOME_TAB_ID && nextMode === "full";
  if (!home && !state.workspaceTabs.some((tab) => tab.id === tabId)) return;
  ctx.store.setState({
    activeWorkspaceTabId: tabId,
    workspaceLayoutMode: nextMode,
    workbenchDrawerOpen: true,
  });
}

function cycleTab(ctx: ControllerContext, direction: "prev" | "next") {
  const state = ctx.store.getState();
  const ids = state.workspaceTabs.map((tab) => tab.id);
  if (state.workspaceLayoutMode === "full") ids.unshift(WORKSPACE_CHAT_HOME_TAB_ID);
  const nextId = cycleWorkspaceTabFocus(ids, state.activeWorkspaceTabId, direction);
  if (nextId) selectTab(ctx, nextId);
}

export function createWorkspaceTabHandlers(ctx: ControllerContext): WorkspaceTabHandlers {
  return {
    "workspaceTab.upsert": (intent) =>
      upsertTab(ctx, intent.tab, intent.activate, intent.layoutMode),
    "workspaceTab.close": (intent) => closeTab(ctx, intent.tabId),
    "workspaceTab.select": (intent) => selectTab(ctx, intent.tabId, intent.layoutMode),
    "workspaceTab.reorder": (intent) =>
      ctx.store.setState((s) => ({
        workspaceTabs: reorderWorkspaceTabsLocal(s.workspaceTabs, intent.tabIds),
      })),
    "workspaceTab.setPinned": ({ tabId, pinned, viewKey }) =>
      updateSessionView(ctx.store, viewKey ?? ctx.store.getState().sessionViewKey, (s) => ({
        workspaceTabs: s.workspaceTabs.map((tab) => {
          if (tab.id !== tabId || tab.kind === "newtab") return tab;
          return { ...tab, isPreview: false, pinned };
        }),
      })),
    "workspaceTab.promote": (intent) =>
      ctx.store.setState((s) => ({
        workspaceTabs: promotePreviewTab(s.workspaceTabs, intent.tabId),
      })),
    "workspaceTab.undoClose": () => undoClose(ctx),
    "workspaceTab.cycleFocus": (intent) => cycleTab(ctx, intent.direction),
    "workspace.setLayoutMode": (intent) => setPanel(ctx, intent.mode),
    "workspace.cycleLayoutMode": () =>
      setPanel(ctx, cycleWorkspaceLayoutMode(ctx.store.getState().workspaceLayoutMode)),
    "workspace.setFullComposerCollapsed": (intent) =>
      ctx.store.setState({ fullComposerCollapsed: intent.collapsed }),
  };
}
