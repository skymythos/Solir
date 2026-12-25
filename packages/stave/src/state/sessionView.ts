import { RESET_FILE_QUERIES, retainToolViews } from "./toolViews";
import { invalidateReview } from "./reviewState";
import { restoreDraft, persistDrafts } from "./draftStorage";
import { pruneRemovedViews, currentSessionViewKey } from "./projectSessions";
import { parseWorkbenchTab, type StaveState, type StaveStoreApi } from "./types";
import { clearUnreadEntry } from "./orchestrationState";
import { protectedFile, retainFileClose } from "./fileDocuments";
import { panelChanged, initialWindowPreferences, loadPanel, savePanel } from "./panelStorage";
import { initialSessionView } from "./initialSessionView";
import type { SessionView, ViewStorage } from "./viewTypes";

function captureView(s: StaveState): SessionView {
  return {
    activeSessionId: s.activeSessionId,
    summaryOpen: s.summaryOpen,
    pullRequest: s.pullRequest,
    goalBusy: s.goalBusy,
    ideEnabled: s.ideEnabled,
    notes: s.notes,
    goalSheet: s.goalSheet,
    workspaceTabs: s.workspaceTabs,
    activeWorkspaceTabId: s.activeWorkspaceTabId,
    workspaceLayoutMode: s.workspaceLayoutMode,
    fullComposerCollapsed: s.fullComposerCollapsed,
    closedTabUndoStack: s.closedTabUndoStack,
    toolViews: s.toolViews,
    reviewNotesByProjectId: s.reviewNotesByProjectId,
    reviewDelivery: s.reviewDelivery,
    reviewDraft: s.reviewDraft,
    documents: new Map([...s.documents].filter(([id]) => protectedFile(s, id))),
    composerMode: s.composerMode,
    composerRoleId: s.composerRoleId,
    composerSending: s.composerSending,
    composerReview: s.composerReview,
    pendingAttachments: s.pendingAttachments,
    draftCreationKey: s.draftCreationKey,
    composerReferences: s.composerReferences,
    prediction: s.prediction,
    composerDraft: s.composerDraft,
    sideChatDraft: s.sideChatDraft,
    composerDraftNonce: s.composerDraftNonce,
    composerQuote: s.composerQuote,
    composerQuoteNonce: s.composerQuoteNonce,
    composerAttachments: s.composerAttachments,
    composerPreviews: s.composerPreviews,
    composerMountedSkills: s.composerMountedSkills,
    composerMountedMcps: s.composerMountedMcps,
    composerTargetEnv: s.composerTargetEnv,
    composerTargetClusterId: s.composerTargetClusterId,
    composerTargetSshHostId: s.composerTargetSshHostId,
    selectedCli: s.selectedCli,
    selectedModel: s.selectedModel,
    selectedEffort: s.selectedEffort,
    collaborationMode: s.collaborationMode,
    annotationDelivery: s.annotationDelivery,
    unifiedAnnotations: s.unifiedAnnotations,
    browserAnnotationMode: s.browserAnnotationMode,
    browserAnnotationExit: s.browserAnnotationExit,
    browserAnnotations: s.browserAnnotations,
  };
}

function switchView(prev: StaveState, next: StaveState, storage?: ViewStorage): StaveState {
  const key = currentSessionViewKey(next);
  if (key === next.sessionViewKey) {
    if (storage && key !== prev.sessionViewKey) savePanel(storage, key, next);
    return next;
  }
  const backgroundViews = new Map(next.backgroundViews);
  if (
    prev.sessionViewKey &&
    (!prev.activeSessionId || next.sessions.some((s) => s.id === prev.activeSessionId))
  )
    backgroundViews.set(prev.sessionViewKey, captureView(prev));
  const view =
    backgroundViews.get(key) ??
    initialSessionView(
      next,
      loadPanel(storage, key),
      next.sessions.find((s) => s.id === next.activeSessionId)
    );
  const restored = restoreDraft(storage, key);
  if (!backgroundViews.has(key) && restored) Object.assign(view, restored);
  backgroundViews.delete(key);
  return {
    ...next,
    ...view,
    sessionViewKey: key,
    projectOverview: null,
    closedThreadTabs: next.closedThreadTabs.filter((id) => id !== next.activeSessionId),
    backgroundViews,
    workbenchDrawerOpen: false,
    review: undefined,
    turnFile: undefined,
    diffs: [],
    files: [],
    ...RESET_FILE_QUERIES,
    gitStatus: null,
    githubPrStatus: null,
    githubPrLoading: false,
    gitBranches: [],
    gitCommits: [],
    gitStashes: [],
    gitBusy: false,
    gitRequest: undefined,
    gitLastDetail: null,
  };
}

function panelVisible(state: StaveState): boolean {
  if (state.workspaceLayoutMode === "full") return true;
  return (
    state.workspaceLayoutMode === "split" &&
    (state.capabilities.viewportClass === "wide" || state.workbenchDrawerOpen)
  );
}

export function visibleSideChatId(state: StaveState) {
  if (!state.workbenchOpen || state.workbenchTab !== "sidechat") return undefined;
  return state.workspaceTabs.find((tab) => tab.id === state.activeWorkspaceTabId)?.targetId;
}

function projectPanel(state: StaveState): StaveState {
  const { workspaceTabs, activeWorkspaceTabId } = state;
  const visible = panelVisible(state);
  const selected = workspaceTabs.find((tab) => tab.id === activeWorkspaceTabId);
  const workbenchTab = parseWorkbenchTab(selected?.kind);
  let activeBrowserTabId: string | null = null;
  let activePtySessionId: string | null = null;
  if (selected?.kind === "browser") activeBrowserTabId = selected.targetId ?? null;
  if (selected?.kind === "terminal") activePtySessionId = selected.targetId ?? null;
  const next = {
    ...state,
    activeBrowserTabId,
    activePtySessionId,
    workbenchOpen: visible,
    workbenchTab,
  };
  const id = visibleSideChatId(next);
  if (id) next.unreadBySession = clearUnreadEntry(next.unreadBySession, id);
  return next;
}

function locationChanged(prev: StaveState, next: StaveState): boolean {
  return (
    next.sessions !== prev.sessions ||
    next.projects !== prev.projects ||
    next.activeSessionId !== prev.activeSessionId ||
    next.activeProjectId !== prev.activeProjectId
  );
}

function persistBackgroundPanels(prev: StaveState, next: StaveState, storage?: ViewStorage) {
  if (
    !storage ||
    prev.backgroundViews === next.backgroundViews ||
    prev.sessionViewKey !== next.sessionViewKey
  )
    return;
  for (const [key, view] of next.backgroundViews) {
    const previous = prev.backgroundViews.get(key);
    if (previous && panelChanged(previous, view)) savePanel(storage, key, view);
  }
}

function applyView(prev: StaveState, next: StaveState, storage?: ViewStorage): StaveState {
  if (prev.sessions.length > next.sessions.length) next = pruneRemovedViews(prev, next, storage);
  if (locationChanged(prev, next)) next = switchView(prev, next, storage);
  if (prev.diffs !== next.diffs) next = invalidateReview(next, prev.diffs);
  if (storage) persistDrafts(storage, prev, next);
  persistBackgroundPanels(prev, next, storage);
  if (panelChanged(prev, next)) {
    if (storage && prev.sessionViewKey === next.sessionViewKey)
      savePanel(storage, next.sessionViewKey, next);
    return projectPanel({ ...next, toolViews: retainToolViews(next) });
  }
  if (
    prev.capabilities !== next.capabilities ||
    prev.workbenchDrawerOpen !== next.workbenchDrawerOpen
  )
    return projectPanel(next);
  return next;
}

export function attachSessionViews(store: StaveStoreApi, storage?: ViewStorage): StaveStoreApi {
  const key = currentSessionViewKey(store.getState());
  store.setState(
    projectPanel({
      ...store.getState(),
      ...initialWindowPreferences(storage),
      ...loadPanel(storage, key),
      ...restoreDraft(storage, key),
      sessionViewKey: key,
    })
  );
  return {
    ...store,
    setState(update, replace?: boolean) {
      store.setState((prev) => {
        let patch = update;
        if (typeof update === "function") patch = update(prev);
        if (patch === prev) return prev;
        if (!replace) patch = { ...prev, ...patch };
        return retainFileClose(applyView(prev, patch as StaveState, storage));
      }, true);
    },
  };
}

export function matchesWorkspace(state: StaveState, projectId: string, sessionId: string): boolean {
  if (state.activeProjectId !== projectId) return false;
  if (sessionId) return sessionId === state.activeSessionId;
  const active = state.sessions.find((s) => s.id === state.activeSessionId);
  return !active?.worktreePath;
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
