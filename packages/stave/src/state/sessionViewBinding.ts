import { retainProjectCreation } from "../types/projectCreation";
import { localProjectMain, visibleProjectThreadId, showProjectList } from "../types/threadPanel";
import { retainProjectArtifact } from "./projectMemory";
import { reconcileProjectMode } from "./projectExecution";
import { visibleSideChatId } from "./sessionView";
import { RESET_FILE_QUERIES, retainToolViews } from "./toolViews";
import { invalidateReview } from "./reviewState";
import { restoreDraft, persistDrafts } from "./draftStorage";
import { sessionViewKey, currentSessionViewKey } from "./projectSessions";
import { parseWorkbenchTab } from "../types/workbench";
import type { StaveState, StaveStoreApi } from "./types";
import { clearUnreadEntry } from "./orchestrationState";
import { protectedFile } from "../types/fileDocument";
import { retainFileClose } from "./fileDocuments";
import {
  removePanel,
  panelChanged,
  initialWindowPreferences,
  loadPanel,
  savePanel,
} from "./panelStorage";
import { initialMode, initialSessionView, shouldKeepView } from "./initialSessionView";
import type { SessionView, ViewStorage } from "./viewTypes";

function pruneRemovedViews(prev: StaveState, next: StaveState, storage?: ViewStorage): StaveState {
  const ids = new Set(next.sessions.map((s) => s.id));
  const backgroundViews = new Map(next.backgroundViews);
  for (const [key, view] of backgroundViews) {
    if (view.activeSessionId && !ids.has(view.activeSessionId)) backgroundViews.delete(key);
  }
  if (storage) {
    const projects = new Map(prev.projects.map((p) => [p.id, p]));
    for (const s of prev.sessions.filter((session) => !ids.has(session.id))) {
      removePanel(
        storage,
        sessionViewKey(s, projects.get(s.projectId ?? ""), s.id, s.projectId ?? null)
      );
    }
  }
  return { ...next, backgroundViews };
}

function captureView(s: StaveState): SessionView {
  return {
    activeSessionId: s.activeSessionId,
    summaryOpen: s.summaryOpen,
    resolvedThreads: s.resolvedThreads,
    projectThreads: s.projectThreads,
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
    workspaceSuggestions: s.workspaceSuggestions,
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

function readyProjectView(prev: StaveState, next: StaveState, storage?: ViewStorage): StaveState {
  if (prev.activeSessionId !== next.activeSessionId || next.composerMode !== "read") return next;
  const main = localProjectMain(next);
  if (!main || prev.sessions.some((row) => row.id === main.id)) return next;
  const open = showProjectList(next);
  const { summaryOpen, resolvedThreads } = loadPanel(storage, next.sessionViewKey, open);
  return { ...next, composerMode: initialMode(next, main), summaryOpen, resolvedThreads };
}

function switchView(prev: StaveState, next: StaveState, storage?: ViewStorage): StaveState {
  const key = currentSessionViewKey(next);
  const initializing =
    prev.runtimeMode === "demo" && next.runtimeMode === "live" && !prev.activeSessionId;
  if (key === next.sessionViewKey) {
    if (initializing && !next.activeSessionId) return { ...next, ...restoreDraft(storage, key) };
    if (storage && key !== prev.sessionViewKey) savePanel(storage, key, next);
    return readyProjectView(prev, next, storage);
  }
  const backgroundViews = new Map(next.backgroundViews);
  if (shouldKeepView(prev, next, initializing))
    backgroundViews.set(prev.sessionViewKey, captureView(prev));
  const view =
    backgroundViews.get(key) ??
    initialSessionView(
      next,
      loadPanel(storage, key, showProjectList(next)),
      next.sessions.find((s) => s.id === next.activeSessionId),
      { storage, key }
    );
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
  const projectChildId = visibleProjectThreadId(next);
  if (projectChildId) next.unreadBySession = clearUnreadEntry(next.unreadBySession, projectChildId);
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

function showingTools(prev: StaveState, next: StaveState) {
  return (
    next.summaryOpen &&
    prev.sessionViewKey === next.sessionViewKey &&
    prev.workspaceLayoutMode === "chat" &&
    next.workspaceLayoutMode !== "chat" &&
    localProjectMain(next)
  );
}

function panelVisibilityChanged(prev: StaveState, next: StaveState) {
  return (
    prev.activeTab !== next.activeTab ||
    prev.projectThreads !== next.projectThreads ||
    (next.summaryOpen && !!next.projectThreads.selectedId && locationChanged(prev, next)) ||
    prev.subagentsBySession !== next.subagentsBySession ||
    prev.capabilities !== next.capabilities ||
    prev.workbenchDrawerOpen !== next.workbenchDrawerOpen
  );
}

function applyView(prev: StaveState, next: StaveState, storage?: ViewStorage): StaveState {
  if (prev.sessions.length > next.sessions.length) next = pruneRemovedViews(prev, next, storage);
  if (locationChanged(prev, next)) next = switchView(prev, next, storage);
  next = retainProjectCreation(prev, next);
  next = retainProjectArtifact(next);
  next = reconcileProjectMode(prev, next);
  if (showingTools(prev, next)) next = { ...next, summaryOpen: false };
  if (prev.diffs !== next.diffs) next = invalidateReview(next, prev.diffs);
  if (storage) persistDrafts(storage, prev, next);
  persistBackgroundPanels(prev, next, storage);
  if (panelChanged(prev, next)) {
    if (storage && prev.sessionViewKey === next.sessionViewKey)
      savePanel(storage, next.sessionViewKey, next);
    return projectPanel({ ...next, toolViews: retainToolViews(next) });
  }
  if (panelVisibilityChanged(prev, next)) return projectPanel(next);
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
