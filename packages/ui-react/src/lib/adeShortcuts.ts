import type { AppIntent, StaveState } from "@solir/stave";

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

function isPureCtrlDigit(ev: ShortcutKeyEvent, digit: "1" | "2"): boolean {
  return ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey && ev.key === digit;
}

function matchPinnedSessionShortcut(ev: ShortcutKeyEvent, state: StaveState): AppIntent | null {
  if (!ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return null;
  const idx = PINNED_DIGIT_INDEX[ev.key];
  if (idx === undefined) return null;
  const pinned = state.sessions.filter((s) => !s.archived && s.pinned);
  const target = pinned[idx];
  if (!target) return null;
  return { kind: "session.select", sessionId: target.id };
}

function isToggleSideChat(ev: ShortcutKeyEvent, lower: string): boolean {
  return hasPrimaryMod(ev) && ev.altKey && !ev.shiftKey && lower === "s";
}

function matchBracketTabCycle(ev: ShortcutKeyEvent): AppIntent | null {
  if (!hasPrimaryMod(ev) || !ev.shiftKey || ev.altKey) return null;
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
  if (lower === "t") return { kind: "workspaceTab.undoClose" };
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

function matchPlainPrimaryShortcut(
  ev: ShortcutKeyEvent,
  lower: string,
  state: StaveState
): AppIntent | null {
  if (!hasPrimaryMod(ev) || ev.shiftKey || ev.altKey) return null;
  if (lower === "k") return { kind: "ui.setSpotlight", open: !state.spotlightOpen };
  if (lower === "b") return { kind: "ui.toggleSidebar" };
  if (lower === "j") return matchTerminalToggle(state);
  return null;
}

export function matchAdeShortcut(ev: ShortcutKeyEvent, state: StaveState): AppIntent | null {
  if (ev.isComposing) return null;
  if (isPureCtrlDigit(ev, "1")) return { kind: "ade.setMode", mode: "chat" };
  if (isPureCtrlDigit(ev, "2")) return { kind: "ade.setMode", mode: "code" };

  const pinnedIntent = matchPinnedSessionShortcut(ev, state);
  if (pinnedIntent) return pinnedIntent;

  const lower = ev.key.toLowerCase();
  if (isToggleSideChat(ev, lower)) {
    return { kind: "ui.toggleSideChat" };
  }
  const shiftIntent = matchShiftShortcut(ev, lower, state);
  if (shiftIntent) return shiftIntent;
  return matchPlainPrimaryShortcut(ev, lower, state);
}

export function attachAdeShortcuts(
  dispatch: ShortcutDispatch,
  getState: () => StaveState
): () => void {
  if (typeof window === "undefined") return () => {};
  const onKeyDown = (ev: KeyboardEvent) => {
    const intent = matchAdeShortcut(ev, getState());
    if (!intent) return;
    ev.preventDefault();
    void dispatch(intent);
  };
  window.addEventListener("keydown", onKeyDown);
  return () => {
    window.removeEventListener("keydown", onKeyDown);
  };
}
