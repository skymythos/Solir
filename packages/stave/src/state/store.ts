import { createStore } from "zustand/vanilla";
import type { Capabilities } from "@solir/native-spec";
import { DEFAULT_PINNED_DESTINATIONS } from "./adeModes";
import { INITIAL_EXTENSIBILITY_STATE } from "./extensibilityState";
import { INITIAL_ORCHESTRATION_STATE } from "./orchestrationState";
import { INITIAL_REMOTE_AND_DELIGHT_STATE } from "./remoteAndDelightState";
import type { ServerApprovedStamp, StaveState, StaveStoreApi } from "./types";

export {
  ADE_MODE_REGISTRY,
  DEFAULT_PINNED_DESTINATIONS,
  MAX_PINNED_DESTINATIONS,
  normalizePinnedDestinations,
  parseAdeMode,
  parsePinnedDestination,
  type AdeModeDescriptor,
  type AdeModeId,
  type PinnedDestinationId,
} from "./adeModes";
export {
  closeWorkspaceTabWithOpenerFocus,
  cycleWorkspaceLayoutMode,
  cycleWorkspaceTabFocus,
  ensureInitialNewTab,
  ensureWorkspaceTabForWorkbench,
  MAX_CLOSED_TAB_UNDO_STACK,
  parseWorkspaceLayoutMode,
  popClosedTabUndo,
  promotePreviewTab,
  pushClosedTabUndo,
  reorderWorkspaceTabsLocal,
  resolveWorkbenchSyncForTab,
  upsertWorkspaceTabLocal,
  WORKSPACE_CHAT_HOME_TAB_ID,
  WORKSPACE_NEW_TAB_KIND,
  type WorkspaceTabCloseResult,
} from "./workspaceTabs";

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
  ChromeProfileInfo,
  PrimaryTab,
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
  resolvedTargetEnv,
  resolvedTargetLocation,
} from "./connectorSelectors";

export function mintServerApprovedStamp(signature: string): ServerApprovedStamp {
  if (!signature || signature.trim().length < 6) {
    throw new Error("INV-09 violation: server signature required to confirm approval");
  }
  return signature as ServerApprovedStamp;
}

const INITIAL_ADE_STATE = {
  workspaceTabs: [],
  activeWorkspaceTabId: "",
  workspaceLayoutMode: "chat" as const,
  fullComposerCollapsed: false,
  closedTabUndoStack: [],
  adeMode: "code" as const,
  pinnedDestinations: DEFAULT_PINNED_DESTINATIONS,
  activeDestination: "home" as const,
  reviewRailOpen: false,
  worktreesByProjectId: {},
  activeWorktreePathByProjectId: {},
  worktreeBusy: false,
};

const INITIAL_CATALOG_STATE = {
  employeeEditorOpen: false,
  editingEmployeeId: null,
  automationEditorOpen: false,
  editingAutomationId: null,
  composerDraftSeed: "",
  composerDraftNonce: 0,
  composerQuote: null,
  composerQuoteNonce: 0,
  employees: [],
  automations: [],
};

const INITIAL_P2P_STATE = {
  product: "Solir",
  architecture: "Stave x Clef",
  transport: "unix-socket / iroh-pqc",
  mode: "local-first",
  byoRelayUrl: "",
  pqcHandshake: "X25519+ML-KEM-1024",
  pqcUpdater: "TUF+Ed25519+ML-DSA-87",
};

const INITIAL_ARTIFACT_BROWSER_STATE = {
  selectedFilePath: null,
  selectedFileContent: null,
  selectedFileHighlightLine: null,
  selectedFileLoading: false,
  selectedFileError: null,
  selectedArtifactPath: null,
  selectedArtifactContent: null,
  selectedArtifactMediaType: null,
  selectedArtifactTruncated: false,
  selectedArtifactLoading: false,
  selectedArtifactError: null,
  sideChatBlocks: [],
  ptySessionsById: {},
  activePtySessionId: null,
  browserTabs: [],
  activeBrowserTabId: null,
  browserAgentActive: false,
  browserAvailable: false,
  browserAnnotationMode: false,
  browserAnnotations: [],
  chromeProfiles: [],
  browserCookieDialogOpen: false,
  browserCookieBusy: false,
};

export function createInitialState(capabilities: Capabilities): StaveState {
  return {
    connected: false,
    runtimeMode: "demo",
    activeTab: "chat",
    activeSessionId: "sess-solir-welcome",
    activeProjectId: null,
    selectedCli: "claude",
    selectedModel: "claude-sonnet-4-6",
    selectedEffort: "high",
    composerAttachments: [],
    composerMountedSkills: [],
    composerMountedMcps: [],
    themePreference: "system",
    conversationDetailMode: "STEPS_COMMANDS",
    followUpQueueMode: "steer",
    localePreference: "system",
    resolvedLocale: "en-US",
    localePrefSeq: 0,
    searchQuery: "",
    sidebarOpenDesktop: true,
    mobileDrawerOpen: false,
    workbenchOpen: false,
    workbenchTab: "diff",
    sideChatOpen: false,
    spotlightOpen: false,
    newProjectDialogOpen: false,
    newProjectName: "",
    newProjectDir: "",
    newProjectDirs: [],
    settingsDialogOpen: false,
    settingsSection: "maas",
    activeApprovalModalId: null,
    toastMessage: null,
    isStreaming: false,
    streamingBySession: {},
    permissionMode: "standard",
    sandbox: null,
    computerUseHost: null,
    computerUseBusy: false,
    tools: [],
    miseDetected: false,
    toolInstallLogs: {},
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
    ...INITIAL_ADE_STATE,
    ...INITIAL_CATALOG_STATE,
    blockIdsBySession: {},
    blocksById: {},
    bookmarkedBlockIdsBySession: {},
    lastEpochBySession: {},
    lastSeqBySession: {},
    loadedSessionIds: {},
    loadingSessionIds: {},
    sessionBlockLruOrder: [],
    unreadBySession: {},
    processedIdempotencyKeys: {},
    cliLockedBySession: {},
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
    sidebarEnvFilter: "all",
    quickPairModalOpen: false,
    connectorPairingBusy: false,
    connectorRemoteLoading: false,
    connectorRemotePage: 1,
    connectorRemoteHasMore: false,
    connectorRemoteError: null,
    ...INITIAL_ORCHESTRATION_STATE,
    ...INITIAL_EXTENSIBILITY_STATE,
    ...INITIAL_REMOTE_AND_DELIGHT_STATE,
  };
}

export function createStaveStore(capabilities: Capabilities): StaveStoreApi {
  return createStore<StaveState>(() => createInitialState(capabilities));
}
