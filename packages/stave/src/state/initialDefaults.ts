import { DEFAULT_PINNED_DESTINATIONS } from "./adeModes";
import { INITIAL_SELECTED_FILE_OPS_STATE } from "./workspaceOpsState";

export const INITIAL_ADE_STATE = {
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

export const INITIAL_CATALOG_STATE = {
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
  selectedFilePath: null,
  selectedFileContent: null,
  selectedFileHighlightLine: null,
  selectedFileLoading: false,
  selectedFileError: null,
  ...INITIAL_SELECTED_FILE_OPS_STATE,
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

export const INITIAL_TOOLS_AND_RATE_LIMIT_STATE = {
  tools: [],
  toolsCheckingUpdates: false,
  miseDetected: false,
  toolInstallLogs: {},
  rateLimitHitBySession: {},
};
