import { EMPTY_LIBRARY } from "./browserLibrary";
import { DEFAULT_SHORTCUTS } from "./workspaceShortcuts";
import type { ProjectThreadView } from "../types/threadPanel";
import type { SessionView, WorkspaceMode } from "./viewTypes";
import type { PendingAttachment } from "../types/composer";

export const INITIAL_WORKSPACE_STATE = {
  sessionViewKey: "",
  sidebarPinnedSessionId: null,
  sidebarWidth: 260,
  workbenchWidth: 580,
  summaryWidth: 320,
  summaryOpen: false,
  workspaceShortcuts: DEFAULT_SHORTCUTS,
  backgroundViews: new Map<string, SessionView>(),
  workbenchDrawerOpen: false,
  toolViews: new Map(),
  documents: new Map(),
  workspaceTabs: [],
  activeWorkspaceTabId: "",
  workspaceLayoutMode: "chat" as const,
  fullComposerCollapsed: false,
  closedTabUndoStack: [],
  worktreesByProjectId: {},
  activeWorktreePathByProjectId: {},
  worktreeBusy: false,
};

const initialThreads: ProjectThreadView = { pane: "threads", selectedId: "", choices: {} };

export function initialDrafts() {
  return {
    projectThreads: initialThreads,
    composerMode: "read" as WorkspaceMode,
    composerRoleId: "",
    composerSending: false,
    composerReview: null,
    pendingAttachments: new Map<string, PendingAttachment>(),
    draftCreationKey: "",
    composerReferences: [],
    prediction: undefined,
    composerDraft: "",
    sideChatDraft: "",
    composerDraftNonce: 0,
    composerQuote: null,
    composerQuoteNonce: 0,
    composerAttachments: [],
    composerPreviews: new Map<string, string>(),
    composerMountedSkills: [],
    composerMountedMcps: [],
  };
}

export const INITIAL_CATALOG_STATE = {
  employeeEditorOpen: false,
  editingEmployeeId: null,
  automationEditorOpen: false,
  editingAutomationId: null,
  employees: [],
  automations: [],
};

export const INITIAL_P2P_STATE = {
  product: "Solir",
  architecture: "Stave x Clef",
  transport: "unix-socket / iroh-pqc",
  mode: "local-first",
  byoRelayUrl: "",
  pqcHandshake: "X25519+ML-KEM-1024",
  pqcUpdater: "TUF+Ed25519+ML-DSA-87",
};

export const INITIAL_ARTIFACT_BROWSER_STATE = {
  selectedArtifactPath: null,
  selectedArtifactContent: null,
  selectedArtifactMediaType: null,
  selectedArtifactTruncated: false,
  selectedArtifactLoading: false,
  selectedArtifactError: null,
  ptySessionsById: {},
  activePtySessionId: null,
  terminalSources: new Map(),
  codeNavigation: { trails: new Map() },
  ptyStarting: new Map(),
  ptyConnection: "ready" as const,
  browserDeviceDefault: false,
  browserMarkersHidden: false,
  browserLibrary: EMPTY_LIBRARY,
  browserTabs: [],
  activeBrowserTabId: null,
  browserAgentActive: false,
  browserAvailable: false,
  browserAnnotationMode: false,
  browserAnnotations: [],
  browserOverlays: new Set<string>(),
  browserCookieDialogOpen: false,
  browserCookieBusy: false,
};

export const INITIAL_TOOLS_AND_RATE_LIMIT_STATE = {
  tools: [],
  toolsCheckingUpdates: false,
  miseDetected: false,
  toolInstallLogs: {},
  rateLimitHitBySession: {},
};
