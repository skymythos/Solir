import { visibleProjectThreadId, localProjectMain } from "../types/threadPanel";
import type { StaveState, StaveStoreApi } from "./types";
import type { SessionView } from "./viewTypes";

export function visibleSideChatId(state: StaveState) {
  if (!state.workbenchOpen || state.workbenchTab !== "sidechat") return undefined;
  return state.workspaceTabs.find((tab) => tab.id === state.activeWorkspaceTabId)?.targetId;
}

export function visibleConversation(state: StaveState, id: string) {
  return (
    id === state.activeSessionId ||
    id === visibleSideChatId(state) ||
    id === visibleProjectThreadId(state)
  );
}

export function matchesWorkspace(state: StaveState, projectId: string, sessionId: string): boolean {
  if (state.activeProjectId !== projectId) return false;
  if (sessionId) return sessionId === state.activeSessionId;
  const active = state.sessions.find((s) => s.id === state.activeSessionId);
  if (active?.workspaceId)
    return active.workspaceId === state.projects.find((p) => p.id === projectId)?.mainSessionId;
  return !active?.worktreePath;
}

export function canChangeMode(state: StaveState, mode: SessionView["composerMode"]) {
  if (state.composerSending || state.composerReview) return false;
  return mode !== "propose" || Boolean(localProjectMain(state));
}

export function editDraft(view: SessionView, text: string) {
  return { composerDraft: text, composerDraftNonce: view.composerDraftNonce + 1 };
}

export function updateSessionView(
  store: StaveStoreApi,
  key: string,
  update: (view: SessionView) => Partial<SessionView> | undefined
): void {
  store.setState((state) => {
    const active = key === state.sessionViewKey;
    let view: SessionView | undefined = state;
    if (!active) view = state.backgroundViews.get(key);
    if (!view) return state;
    const patch = update(view);
    if (!patch) return state;
    if (active) return patch;
    const backgroundViews = new Map(state.backgroundViews);
    backgroundViews.set(key, { ...view, ...patch });
    return { backgroundViews };
  });
}
