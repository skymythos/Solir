import { createStore } from "zustand/vanilla";
import { attachSessionViews } from "./sessionView";
import { protectedFile } from "./fileDocuments";
import { detachedTabId } from "./workspaceTabs";
import type { ViewStorage, WorkspaceTabDescriptor } from "./viewTypes";
import type { Capabilities } from "@solir/native-spec";
import { INITIAL_CONNECTOR_EXTRAS_STATE } from "./connectorExtrasState";
import { INITIAL_EXTENSIBILITY_STATE } from "./extensibilityState";
import {
  INITIAL_WORKSPACE_STATE,
  INITIAL_ARTIFACT_BROWSER_STATE,
  INITIAL_CATALOG_STATE,
  initialDrafts,
  INITIAL_P2P_STATE,
  INITIAL_TOOLS_AND_RATE_LIMIT_STATE,
} from "./initialDefaults";
import { INITIAL_ORCHESTRATION_STATE } from "./orchestrationState";
import { INITIAL_REMOTE_AND_DELIGHT_STATE } from "./remoteAndDelightState";
import { INITIAL_WORKSPACE_OPS_STATE } from "./workspaceOpsState";
import type { ServerApprovedStamp, StaveState, StaveStoreApi } from "./types";

export {
  closeWorkspaceTabWithOpenerFocus,
  cycleWorkspaceLayoutMode,
  cycleWorkspaceTabFocus,
  detachedTabId,
  ensureInitialNewTab,
  ensureWorkspaceTabForWorkbench,
  MAX_CLOSED_TAB_UNDO_STACK,
  parseWorkspaceLayoutMode,
  popClosedTabUndo,
  promotePreviewTab,
  pushClosedTabUndo,
  reorderWorkspaceTabsLocal,
  upsertWorkspaceTabLocal,
  WORKSPACE_CHAT_HOME_TAB_ID,
  WORKSPACE_NEW_TAB_KIND,
  type WorkspaceTabCloseResult,
} from "./workspaceTabs";

export {
  areBlockDescriptorsEqual,
  buildSessionBlockDescriptors,
  rebuildSessionBlockDescriptors,
  replaceSessionBlockDescriptor,
  toBlockStructuralDescriptor,
  upsertSessionBlockDescriptor,
} from "./blockDescriptors";
export type { BlockStructuralDescriptor } from "@solir/protocol";
export {
  applyCausalEnvelope,
  assertInv08StateSafety,
  MAX_STATE_PAYLOAD_BYTES,
} from "./causalEnvelope";
export {
  MAX_BOOKMARKED_SESSIONS,
  MAX_BOOKMARKS_PER_SESSION,
  parseSessionBookmarks,
  persistSessionBookmarks,
  pruneSessionBookmarks,
  serializeSessionBookmarks,
  TIMELINE_BOOKMARKS_STORAGE_KEY,
  toggleSessionBookmark,
  type SessionBookmarksMap,
} from "./sessionBookmarks";
export {
  collectActiveSetSessionIds,
  evictPassiveSessionBlocks,
  evictSessionBlocksPatch,
  MAX_HYDRATED_PASSIVE_SESSIONS,
  touchLruOrder,
  type SessionHydrationPatch,
} from "./sessionHydration";
export {
  INITIAL_EXTENSIBILITY_STATE,
  pluginActionBusyKeyOf,
  pluginPanelResultKey,
  type StaveExtensibilityState,
} from "./extensibilityState";
export * from "./remoteAndDelightState";
export * from "./workspaceOpsState";
export {
  buildWorktreeRecoveryNotice,
  clearUnreadEntry,
  INITIAL_ORCHESTRATION_STATE,
  type StaveOrchestrationState,
} from "./orchestrationState";
export type {
  AuthoritativeApprovalRecord,
  BrowserAnnotationItem,
  BrowserBoundsRect,
  BrowserPartitionMode,
  BrowserSlotTab,
  PrimaryTab,
  ProjectOverviewSection,
  ProjectMemoryEntry,
  ServerApprovedStamp,
  SettingsSection,
  SidebarEnvFilter,
  StaveState,
  StaveStoreApi,
  TopicCursorState,
  WorkbenchTab,
} from "./types";
export {
  activeConnectorCluster,
  isSessionLocationPinned,
  resolvedTargetClusterId,
  resolvedTargetSshHostId,
  resolvedTargetEnv,
  resolvedTargetLocation,
} from "./connectorSelectors";

export function mintServerApprovedStamp(signature: string): ServerApprovedStamp {
  if (!signature || signature.trim().length < 6) {
    throw new Error("INV-09 violation: server signature required to confirm approval");
  }
  return signature as ServerApprovedStamp;
}

function initialExecutionState() {
  return { isStreaming: false, pendingReceipts: {}, streamingBySession: {}, stopBySession: {} };
}
function initialConversationState() {
  return {
    blockIdsBySession: {},
    blockDescriptorsBySession: {},
    blocksById: {},
    bookmarkedBlockIdsBySession: {},
    lastEpochBySession: {},
    lastSeqBySession: {},
    loadedSessionIds: {},
    loadingSessionIds: {},
    processesBySession: {},
    resourcesBySession: {},
    findBySession: {},
    responsePicking: {},
    historyActions: {},
    historyBySession: {},
    sessionBlockLruOrder: [],
    unreadBySession: {},
    processedIdempotencyKeys: {},
  };
}

export function createInitialState(capabilities: Capabilities): StaveState {
  return {
    connected: false,
    runtimeMode: "demo",
    activeTab: "chat",
    projectOverview: null,
    closedThreadTabs: [],
    activeSessionId: "",
    activeProjectId: null,
    selectedCli: "claude",
    selectedModel: "",
    selectedEffort: "",
    ...initialDrafts(),
    themePreference: "system",
    conversationDetailMode: "STEPS_COMMANDS",
    followUpQueueMode: "queue",
    showPredictions: true,
    acceptedPrediction: false,
    localePreference: "system",
    resolvedLocale: "en-US",
    localePrefSeq: 0,
    searchQuery: "",
    sidebarOpenDesktop: true,
    mobileDrawerOpen: false,
    workbenchOpen: false,
    workbenchTab: null,
    spotlightOpen: false,
    newProjectDialogOpen: false,
    newProjectName: "",
    newProjectDir: "",
    newProjectDirs: [],
    settingsSection: "maas",
    activeApprovalModalId: null,
    toastMessage: null,
    ...initialExecutionState(),
    permissionMode: "standard",
    sandbox: null,
    computerUseHost: null,
    computerUseBusy: false,
    ...INITIAL_TOOLS_AND_RATE_LIMIT_STATE,
    configuredSecrets: {},
    capabilities,
    projects: [],
    sessions: [],
    diffs: [],
    files: [],
    clis: [],
    maas: { providers: [], cliRouting: {} },
    maasBusyAction: null,
    skills: [],
    mcpServers: [],
    p2p: INITIAL_P2P_STATE,
    daemonEpoch: 0,
    topicCursors: {},
    replayPendingByTopic: {},
    ...INITIAL_WORKSPACE_STATE,
    ...INITIAL_CATALOG_STATE,
    ...initialConversationState(),
    projectRootPreview: null,
    approvalsById: {},
    usageBySession: {},
    turnDurationMsByTurnId: {},
    threadsBySession: {},
    projectMemoryByProjectId: {},
    projectArtifactsByProjectId: {},
    ...INITIAL_ARTIFACT_BROWSER_STATE,
    ptyAvailable: capabilities.supportsLocalPty,
    connector: { activeClusterId: "", profiles: [] },
    composerTargetEnv: "local",
    composerTargetClusterId: "",
    composerTargetSshHostId: "",
    sidebarEnvFilter: "all",
    quickPairModalOpen: false,
    connectorPairingBusy: false,
    connectorRemoteLoading: false,
    connectorRemotePage: 1,
    connectorRemoteHasMore: false,
    connectorRemoteError: null,
    ...INITIAL_CONNECTOR_EXTRAS_STATE,
    ...INITIAL_ORCHESTRATION_STATE,
    reviewNotesByProjectId: {},
    ...INITIAL_EXTENSIBILITY_STATE,
    ...INITIAL_REMOTE_AND_DELIGHT_STATE,
    ...INITIAL_WORKSPACE_OPS_STATE,
  };
}

export function createStaveStore(capabilities: Capabilities, storage?: ViewStorage): StaveStoreApi {
  const store = createStore<StaveState>(() => createInitialState(capabilities));
  return attachSessionViews(store, storage);
}

export function hasPageNotes(state: StaveState, id?: string) {
  return Boolean(id && state.browserAnnotations.some((note) => note.tabId === id));
}

export function tabCloseBlocker(state: StaveState, tabId: string) {
  if (protectedFile(state, tabId)) return "web:files.finishEditing";
  const tab = state.workspaceTabs.find((item) => item.id === tabId);
  if (tab?.kind === "browser" && hasPageNotes(state, tab.targetId))
    return "web:page.finishAnnotations";
}

export function canCloseInGroup(state: StaveState, tab: WorkspaceTabDescriptor) {
  return (
    !tab.pinned &&
    !tabCloseBlocker(state, tab.id) &&
    !state.detachedTabIds.includes(detachedTabId(state.activeSessionId, tab.id))
  );
}
