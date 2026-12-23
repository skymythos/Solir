import type { AppIntent, StaveState } from "@solir/stave";
import { activeConnectorCluster, canCloseInGroup, WORKSPACE_CHAT_HOME_TAB_ID } from "@solir/stave";
import { groupSidebar } from "../components/sidebarGroups";

export interface ShortcutKeyEvent {
  readonly key: string;
  readonly code?: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly isComposing?: boolean;
}

export type ShortcutDispatch = (intent: AppIntent) => Promise<void> | void;

const PINNED_DIGIT_INDEX: Readonly<Record<string, number>> = {
  "1": 0,
  "2": 1,
  "3": 2,
  "4": 3,
  "5": 4,
  "6": 5,
  "7": 6,
  "8": 7,
  "9": 8,
};

function hasPrimaryMod(ev: ShortcutKeyEvent): boolean {
  return ev.metaKey || ev.ctrlKey;
}

function matchPinnedSessionShortcut(ev: ShortcutKeyEvent, state: StaveState): AppIntent | null {
  if (!ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return null;
  const idx = PINNED_DIGIT_INDEX[ev.key];
  if (idx === undefined) return null;
  const { pinned } = groupSidebar({
    sessions: state.sessions,
    projects: state.projects,
    env: state.sidebarEnvFilter,
    clusterId: activeConnectorCluster(state)?.clusterId,
    query: state.searchQuery.trim().toLowerCase(),
  });
  const target = pinned[idx];
  if (!target) return null;
  return { kind: "session.select", sessionId: target.id, fromPinned: true };
}

function isToggleSideChat(ev: ShortcutKeyEvent, lower: string): boolean {
  return hasPrimaryMod(ev) && ev.altKey && !ev.shiftKey && (lower === "s" || ev.code === "KeyS");
}

function matchBracketTabCycle(ev: ShortcutKeyEvent): AppIntent | null {
  if (ev.key === "[" || ev.key === "{" || ev.code === "BracketLeft") {
    return { kind: "workspaceTab.cycleFocus", direction: "prev" };
  }
  if (ev.key === "]" || ev.key === "}" || ev.code === "BracketRight") {
    return { kind: "workspaceTab.cycleFocus", direction: "next" };
  }
  return null;
}

function matchShiftShortcut(
  ev: ShortcutKeyEvent,
  lower: string,
  state: StaveState
): AppIntent | null {
  if (!hasPrimaryMod(ev) || !ev.shiftKey || ev.altKey) return null;
  if (lower === "b") return { kind: "workspace.cycleLayoutMode" };
  if (lower === "f") return tabIntent("full-view", state);
  if (lower === "t") return tabIntent("reopen-closed-tab", state);
  if (lower === "e") return tabIntent("toggle-files", state);
  if (ev.ctrlKey && lower === "g") return tabIntent("open-review", state);
  return matchShiftPunctuation(ev, state);
}

function matchShiftPunctuation(ev: ShortcutKeyEvent, state: StaveState): AppIntent | null {
  if ((ev.key === "." || ev.key === ">" || ev.code === "Period") && state.browserAvailable) {
    return { kind: "browser.setAnnotationMode", enabled: !state.browserAnnotationMode };
  }
  return matchBracketTabCycle(ev);
}

function matchTerminalToggle(state: StaveState): AppIntent | null {
  if (!state.capabilities.supportsLocalPty) return null;
  if (state.workbenchOpen && state.workbenchTab === "terminal") {
    return { kind: "ui.toggleWorkbench" };
  }
  return { kind: "ui.setWorkbenchTab", tab: "terminal" };
}

export type WorkspaceTabCommand =
  | "new-tab"
  | "close-tab"
  | "full-view"
  | "close-other-tabs"
  | "reopen-closed-tab"
  | "toggle-files"
  | "toggle-changes"
  | "open-review";

export function workspaceTabViewMode(state: StaveState) {
  if (
    state.workspaceLayoutMode === "full" &&
    state.activeWorkspaceTabId !== WORKSPACE_CHAT_HOME_TAB_ID
  )
    return "split" as const;
  return "full" as const;
}

const overlaySelector =
  '[role="alertdialog"],[role="dialog"]:not([data-workspace-pane]),[role="menu"]';

function blocked(state: StaveState) {
  if (
    state.spotlightOpen ||
    state.activeApprovalModalId ||
    state.mobileDrawerOpen ||
    state.newProjectDialogOpen ||
    state.browserCookieDialogOpen
  )
    return true;
  if (typeof document === "undefined") return false;
  return Boolean(
    document.activeElement?.closest(overlaySelector) ||
    document.querySelector(
      '[role="alertdialog"],[role="dialog"][aria-modal="true"]:not([data-workspace-pane])'
    )
  );
}

function tabCloseCommand(state: StaveState, others: boolean): AppIntent | "close-window" | null {
  if (state.activeTab !== "chat" || !state.workbenchOpen) {
    if (!others) return "close-window";
    return null;
  }
  const tabId = state.activeWorkspaceTabId;
  if (!state.workspaceTabs.some((tab) => tab.id === tabId)) return null;
  if (!others) return { kind: "workspaceTab.close", tabId };
  const tabIds = state.workspaceTabs
    .filter((tab) => tab.id !== tabId && canCloseInGroup(state, tab))
    .map((tab) => tab.id);
  if (!tabIds.length) return null;
  return { kind: "workspaceTab.closeMany", viewKey: state.sessionViewKey, tabIds };
}

export function resolveWorkspaceTabCommand(
  command: WorkspaceTabCommand,
  state: StaveState
): AppIntent | "close-window" | null {
  if (blocked(state)) return null;
  if (command === "close-tab" || command === "close-other-tabs")
    return tabCloseCommand(state, command === "close-other-tabs");
  if (state.activeTab !== "chat") return null;
  if (command === "full-view")
    return { kind: "workspace.setLayoutMode", mode: workspaceTabViewMode(state) };
  if (command === "new-tab") return { kind: "workspaceTab.new" };
  if (command === "reopen-closed-tab") return { kind: "workspaceTab.undoClose" };
  return panelCommand(command, state);
}

const panelTargets = {
  "toggle-files": "files",
  "toggle-changes": "diff",
  "open-review": "diff",
} as const;

function panelCommand(command: keyof typeof panelTargets, state: StaveState): AppIntent {
  const tab = panelTargets[command];
  if (command !== "open-review" && state.workbenchOpen && state.workbenchTab === tab)
    return { kind: "workspace.setLayoutMode", mode: "chat" };
  return { kind: "ui.setWorkbenchTab", tab };
}

function tabIntent(command: WorkspaceTabCommand, state: StaveState) {
  const intent = resolveWorkspaceTabCommand(command, state);
  if (intent === "close-window") return null;
  return intent;
}

function matchTabShortcut(
  event: ShortcutKeyEvent,
  lower: string,
  state: StaveState
): AppIntent | null {
  if (event.ctrlKey && state.workbenchOpen && state.workbenchTab === "terminal") return null;
  if (lower === "t") return tabIntent("new-tab", state);
  if (lower === "w") return tabIntent("close-tab", state);
  return null;
}

function canCycle(state: StaveState) {
  return state.activeTab === "chat" && state.workbenchOpen && !blocked(state);
}

function matchPanelShortcut(ev: ShortcutKeyEvent, state: StaveState): AppIntent | null {
  if (!hasPrimaryMod(ev)) return null;
  if (ev.ctrlKey && ev.key === "Tab" && !ev.altKey && canCycle(state)) {
    if (ev.shiftKey) return { kind: "workspaceTab.cycleFocus", direction: "prev" };
    return { kind: "workspaceTab.cycleFocus", direction: "next" };
  }
  if (!ev.altKey || ev.shiftKey) return null;
  return matchOptionKey(ev, state);
}

function matchOptionKey(ev: ShortcutKeyEvent, state: StaveState) {
  const key = ev.code || ev.key.toLowerCase();
  if (key === "KeyW" || key === "w") return tabIntent("close-other-tabs", state);
  if (key === "KeyB" || key === "b") return tabIntent("toggle-changes", state);
  return null;
}

function matchPlainPrimaryShortcut(
  ev: ShortcutKeyEvent,
  lower: string,
  state: StaveState
): AppIntent | null {
  if (!hasPrimaryMod(ev) || ev.shiftKey || ev.altKey) return null;
  const tab = matchTabShortcut(ev, lower, state);
  if (tab) return tab;
  if (lower === "n")
    return { kind: "session.create", projectId: state.activeProjectId ?? undefined };
  if (lower === "k") return { kind: "ui.setSpotlight", open: !state.spotlightOpen };
  if (lower === "b") return { kind: "ui.toggleSidebar" };
  if (lower === "j") return matchTerminalToggle(state);
  return null;
}

export function matchAdeShortcut(ev: ShortcutKeyEvent, state: StaveState): AppIntent | null {
  if (ev.isComposing) return null;

  const pinnedIntent = matchPinnedSessionShortcut(ev, state);
  if (pinnedIntent) return pinnedIntent;

  const lower = ev.key.toLowerCase();
  if (isToggleSideChat(ev, lower)) {
    return { kind: "ui.toggleSideChat" };
  }
  const panel = matchPanelShortcut(ev, state);
  if (panel) return panel;
  const shiftIntent = matchShiftShortcut(ev, lower, state);
  if (shiftIntent) return shiftIntent;
  return matchPlainPrimaryShortcut(ev, lower, state);
}

export function focusChatInput(side = true) {
  let id = "solir-sidechat-input";
  if (!side) id = "solir-composer-input";
  const target = document.getElementById(id);
  if (!(target instanceof HTMLTextAreaElement) || target.disabled) return false;
  target.focus({ preventScroll: true });
  return document.activeElement === target;
}

function switchChatInput(ev: KeyboardEvent, state: StaveState) {
  if (!ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.altKey || ev.isComposing) return false;
  if (ev.key !== "/" && ev.code !== "Slash") return false;
  if (!/Macintosh|Mac OS X/.test(navigator.userAgent) || blocked(state)) return false;
  return toggleChatFocus();
}
export function toggleChatFocus() {
  if (!document.getElementById("solir-sidechat-input")) return false;
  const side = document.activeElement?.closest('[data-testid="solir-side-chat"]');
  return focusChatInput(!side);
}

export function attachAdeShortcuts(
  dispatch: ShortcutDispatch,
  getState: () => StaveState
): () => void {
  if (typeof window === "undefined") return () => {};
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.defaultPrevented) return;
    if (ev.target instanceof Element && ev.target.closest(overlaySelector)) return;
    const state = getState();
    if (switchChatInput(ev, state)) return ev.preventDefault();
    const intent = matchAdeShortcut(ev, state);
    if (!intent) return;
    ev.preventDefault();
    void dispatch(intent);
  };
  window.addEventListener("keydown", onKeyDown);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
  };
}
