import {
  resolveSideClose,
  closeMany,
  commitClose,
  promptFileClose,
  resolveFileClose,
} from "./workspaceClose";
import {
  customizeShortcuts,
  DEFAULT_SHORTCUTS,
  recordShortcut,
  saveShortcuts,
} from "../state/workspaceShortcuts";
import type { ShortcutPreferences } from "../state/viewTypes";
import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "../types/workspace";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { tabCloseBlocker } from "../state/tabSafety";
import {
  insertNewTab,
  selectWorkspaceTabs,
  renameWorkspaceTab,
  cycleWorkspaceTabFocus,
  ensureInitialNewTab,
  ensureWorkspaceTabForWorkbench,
  detachedTabId,
  popClosedTabUndo,
  promotePreviewTab,
  reorderWorkspaceTabsLocal,
  upsertWorkspaceTabLocal,
  WORKSPACE_CHAT_HOME_TAB_ID,
} from "../state/workspaceTabs";
import type { StaveState } from "../state/types";
import type { WorkbenchTab } from "../types/workbench";
import { cycleWorkspaceLayoutMode } from "../types/workspaceLayout";
import { updateSessionView } from "../state/sessionView";
import { protectedFile } from "../types/fileDocument";
import { formatPromptWithQuote } from "./sendDraft";
import { openSideChat, canStartSideChat } from "./sideChatController";
import type { ControllerContext } from "./types";
import type { WorkspaceTabAppIntent } from "../intents/workspaceTypes";

type WorkspaceTabHandlers = Pick<
  ParsedIntentRegistry,
  WorkspaceTabAppIntent["kind"] | "sidechat.close"
>;

function openMode(state: StaveState): WorkspaceLayoutMode {
  if (state.workspaceLayoutMode === "full") return "full";
  return "split";
}

function panelSelection(state: StaveState, kind?: WorkbenchTab) {
  if (kind) return ensureWorkspaceTabForWorkbench(state.workspaceTabs, kind, state.activeProjectId);
  return ensureInitialNewTab(
    state.workspaceTabs,
    state.activeWorkspaceTabId,
    state.activeProjectId
  );
}

function setPanel(ctx: ControllerContext, mode: WorkspaceLayoutMode, kind?: WorkbenchTab): void {
  const state = ctx.store.getState();
  if (mode === "chat") {
    ctx.store.setState({ workspaceLayoutMode: "chat", workbenchDrawerOpen: false });
    return;
  }
  const selection = panelSelection(state, kind);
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
  const parent = canStartSideChat(state);
  if (parent?.revision) return openSideChat(ctx, { kind: "sidechat.open", quote });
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
  const blocker = tabCloseBlocker(prev, tabId);
  if (blocker) {
    selectTab(ctx, tabId);
    if (promptFileClose(ctx, tabId)) return;
    return ctx.showToast(ctx.i18n.t(blocker));
  }
  commitClose(ctx, prev, new Set([tabId]));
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

export function revealConversation(ctx: ControllerContext) {
  const view = ctx.store.getState();
  if (view.workspaceLayoutMode === "full") return selectTab(ctx, WORKSPACE_CHAT_HOME_TAB_ID);
  if (view.capabilities.viewportClass !== "wide" && view.workbenchOpen) setPanel(ctx, "chat");
}

function selectTab(
  ctx: ControllerContext,
  tabId: string,
  mode?: WorkspaceLayoutMode,
  replaceTabId?: string
) {
  const state = ctx.store.getState();
  const nextMode = mode ?? openMode(state);
  const home = tabId === WORKSPACE_CHAT_HOME_TAB_ID && nextMode === "full";
  if (!home && !state.workspaceTabs.some((tab) => tab.id === tabId)) return;
  const workspaceTabs = selectWorkspaceTabs(state, tabId, replaceTabId);
  if (!workspaceTabs) return;
  ctx.store.setState({
    workspaceTabs,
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

function updateShortcuts(ctx: ControllerContext, value: ShortcutPreferences) {
  ctx.store.setState({ workspaceShortcuts: value });
  try {
    saveShortcuts(ctx.viewStorage, value);
  } catch {
    ctx.showToast(ctx.i18n.t("web:workbench.shortcutsSaveFailed"));
  }
}

export function createWorkspaceTabHandlers(ctx: ControllerContext): WorkspaceTabHandlers {
  return {
    "sidechat.close": (intent) => resolveSideClose(ctx, intent),
    "workspaceTab.new": ({ afterId }) => {
      const state = ctx.store.getState();
      const next = insertNewTab(state, afterId);
      if (next)
        ctx.store.setState({
          ...next,
          workspaceLayoutMode: openMode(state),
          workbenchDrawerOpen: true,
        });
    },
    "workspaceTab.rename": ({ tabId, title }) => {
      const state = ctx.store.getState();
      const tab = state.workspaceTabs.find((t) => t.id === tabId);
      if (tab && mayEditTab(state, tab))
        ctx.store.setState({ workspaceTabs: renameWorkspaceTab(state.workspaceTabs, tab, title) });
    },
    "workspace.setShortcuts": ({ order, pins }) =>
      updateShortcuts(
        ctx,
        customizeShortcuts(ctx.store.getState().workspaceShortcuts, order, pins)
      ),
    "workspace.recordShortcut": ({ id }) =>
      updateShortcuts(ctx, recordShortcut(ctx.store.getState().workspaceShortcuts, id)),
    "workspace.resetShortcuts": () => updateShortcuts(ctx, DEFAULT_SHORTCUTS),
    "workspaceTab.upsert": (intent) =>
      upsertTab(ctx, intent.tab, intent.activate, intent.layoutMode),
    "workspaceTab.resolveFileClose": ({ token, discard }) => resolveFileClose(ctx, token, discard),
    "workspaceTab.closeMany": ({ viewKey, tabIds }) => closeMany(ctx, viewKey, tabIds),
    "workspaceTab.close": (intent) => closeTab(ctx, intent.tabId),
    "workspaceTab.select": (intent) =>
      selectTab(ctx, intent.tabId, intent.layoutMode, intent.replaceTabId),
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
