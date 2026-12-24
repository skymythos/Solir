import type { BrowserSlotTab, BrowserPartitionMode } from "./browserPage";
import type { SessionView, ShortcutPreferences } from "./viewTypes";
import type { StoreApi } from "zustand/vanilla";
import type {
  ApprovalItem,
  AutomationSummary,
  CLIRuntimeInfo,
  ConnectorSnapshotSummary,
  ConversationDetailMode,
  DiffFileSummary,
  EmployeeSummary,
  FollowUpQueueMode,
  MaasStateSnapshot,
  MCPServerInfo,
  P2PStatus,
  PermissionModeName,
  ProjectArtifactSummary,
  ProjectMemoryState,
  PtySessionSummary,
  RateLimitHitSummary,
  SandboxState,
  SessionContextUsage,
  SessionSummary,
  SessionThreadSummary,
  SkillInfo,
  ToolEntrySummary,
  WorkspaceFileNode,
  WorkspaceProject,
  WorktreeSummary,
} from "@solir/protocol";
import type {
  Capabilities,
  ComposerQuote,
  ComputerUseHostStatus,
  ThemePreference,
} from "@solir/native-spec";
export type { ComposerQuote };
import type { LocalePreference, SupportedLocale } from "@solir/i18n";
import type { StaveBlockStoreState } from "./blockDescriptors";
import type { StaveConnectorExtrasState } from "./connectorExtrasState";
import type { StaveExtensibilityState } from "./extensibilityState";
import type { StaveOrchestrationState } from "./orchestrationState";
import type { StaveRemoteAndDelightState } from "./remoteAndDelightState";
import type { StaveWorkspaceOpsState } from "./workspaceOpsState";
import type { SessionBookmarksMap } from "./sessionBookmarks";

export const PROJECT_OVERVIEW_SECTIONS = ["threads", "memory", "artifacts", "dag"] as const;
export type ProjectOverviewSection = (typeof PROJECT_OVERVIEW_SECTIONS)[number];
export type PrimaryTab = "chat" | "automation" | "employees" | "market" | "settings";
export const WORKBENCH_TABS = [
  "sources",
  "outputs",
  "processes",
  "pull-request",
  "files",
  "diff",
  "tasks",
  "p2p",
  "terminal",
  "browser",
  "threads",
  "sidechat",
  "mcp",
  "plugin",
] as const;
export type WorkbenchTab = (typeof WORKBENCH_TABS)[number];

export function parseWorkbenchTab(value: unknown): WorkbenchTab | null {
  return WORKBENCH_TABS.find((kind) => kind === value) ?? null;
}

export type SettingsSection =
  | "maas"
  | "appearance"
  | "navigation"
  | "isolation"
  | "archive"
  | "audit"
  | "hooks"
  | "p2p"
  | "connector";
export type { BrowserSlotTab, BrowserPartitionMode };
export type SidebarEnvFilter = "all" | "local" | "remote";

export type { BrowserBoundsRect, BrowserAnnotationItem } from "./viewTypes";

declare const ServerApprovalBrand: unique symbol;
export type ServerApprovedStamp = string & { readonly [ServerApprovalBrand]: true };

export interface AuthoritativeApprovalRecord extends ApprovalItem {
  readonly serverSignature?: ServerApprovedStamp;
  readonly submitting?: boolean;
}

export interface TopicCursorState {
  readonly epoch: number;
  readonly seq: number;
}

export interface ProjectMemoryEntry extends ProjectMemoryState {
  readonly loading?: boolean;
  readonly saving?: boolean;
  readonly error?: string | null;
}

export interface StaveState
  extends
    SessionView,
    StaveBlockStoreState,
    StaveConnectorExtrasState,
    StaveOrchestrationState,
    StaveExtensibilityState,
    StaveRemoteAndDelightState,
    StaveWorkspaceOpsState {
  readonly sideClose?: {
    readonly token: string;
    readonly viewKey: string;
    readonly draft: string;
    readonly tabs: readonly import("./viewTypes").WorkspaceTabDescriptor[];
  };
  readonly turnFile?: import("./viewTypes").TurnFile;
  readonly connected: boolean;
  readonly runtimeMode: "live" | "demo";
  readonly activeTab: PrimaryTab;
  readonly projectOverview: ProjectOverviewSection | null;
  readonly closedThreadTabs: readonly string[];
  readonly activeProjectId: string | null;
  readonly themePreference: ThemePreference;
  readonly conversationDetailMode: ConversationDetailMode;
  readonly followUpQueueMode: FollowUpQueueMode;
  readonly localePreference: LocalePreference;
  readonly resolvedLocale: SupportedLocale;
  readonly localePrefSeq: number;
  readonly searchQuery: string;
  readonly sidebarOpenDesktop: boolean;
  readonly sidebarPinnedSessionId: string | null;
  readonly sidebarWidth: number;
  readonly workbenchWidth: number;
  readonly summaryWidth: number;
  readonly workspaceShortcuts: ShortcutPreferences;
  readonly mobileDrawerOpen: boolean;
  readonly workbenchOpen: boolean;
  readonly workbenchTab: WorkbenchTab | null;
  readonly spotlightOpen: boolean;
  readonly newProjectDialogOpen: boolean;
  readonly newProjectName: string;
  readonly newProjectDir: string;
  readonly newProjectDirs: readonly string[];
  readonly employeeEditorOpen: boolean;
  readonly editingEmployeeId: string | null;
  readonly automationEditorOpen: boolean;
  readonly editingAutomationId: string | null;
  readonly codeNavigation: import("./navigationTypes").CodeNavigationState;
  readonly settingsSection: SettingsSection;
  readonly activeApprovalModalId: string | null;
  readonly toastMessage: string | null;
  readonly isStreaming: boolean;
  readonly pendingReceipts: Readonly<Record<string, string>>;
  readonly stopBySession: Readonly<Record<string, "stopping" | "recheck">>;
  readonly streamingBySession: Readonly<Record<string, boolean>>;
  readonly permissionMode: PermissionModeName;
  readonly sandbox: SandboxState | null;
  readonly computerUseHost: ComputerUseHostStatus | null;
  readonly computerUseBusy: boolean;
  readonly tools: readonly ToolEntrySummary[];
  readonly toolsCheckingUpdates: boolean;
  readonly miseDetected: boolean;
  readonly toolInstallLogs: Readonly<Record<string, readonly string[]>>;
  readonly rateLimitHitBySession: Readonly<Record<string, RateLimitHitSummary>>;
  readonly configuredSecrets: Readonly<Record<string, boolean>>;
  readonly capabilities: Capabilities;

  readonly projects: readonly WorkspaceProject[];
  readonly sessions: readonly SessionSummary[];
  readonly employees: readonly EmployeeSummary[];
  readonly automations: readonly AutomationSummary[];
  readonly review?: import("./toolViews").ReviewSnapshot;
  readonly diffs: readonly DiffFileSummary[];
  readonly files: readonly WorkspaceFileNode[];
  readonly exportingFile?: string;
  readonly fileClose?: import("./viewTypes").FileClose;
  readonly fileSearch?: import("./toolViews").FileSearch;
  readonly searchRecall?: import("./toolViews").SearchRecall;
  readonly fileCatalog?: import("./toolViews").TreeCatalog;
  readonly clis: readonly CLIRuntimeInfo[];
  readonly maas: MaasStateSnapshot;
  readonly maasBusyAction: string | null;
  readonly skills: readonly SkillInfo[];
  readonly mcpServers: readonly MCPServerInfo[];
  readonly p2p: P2PStatus;
  readonly daemonEpoch: number;
  readonly topicCursors: Readonly<Record<number, TopicCursorState>>;
  readonly replayPendingByTopic: Readonly<Record<number, true>>;
  readonly sessionViewKey: string;
  readonly backgroundViews: ReadonlyMap<string, SessionView>;
  readonly workbenchDrawerOpen: boolean;
  readonly worktreesByProjectId: Readonly<Record<string, readonly WorktreeSummary[]>>;
  readonly activeWorktreePathByProjectId: Readonly<Record<string, string>>;
  readonly worktreeBusy: boolean;

  readonly bookmarkedBlockIdsBySession: SessionBookmarksMap;
  readonly lastEpochBySession: Readonly<Record<string, number>>;
  readonly lastSeqBySession: Readonly<Record<string, number>>;
  readonly loadedSessionIds: Readonly<Record<string, true>>;
  readonly loadingSessionIds: Readonly<Record<string, true>>;
  readonly processesBySession: Readonly<
    Record<string, import("./sessionProcesses").SessionProcessList>
  >;
  readonly resourcesBySession: Readonly<
    Record<string, import("./conversationResources").ResourcePage>
  >;
  readonly findBySession: Readonly<Record<string, import("./conversationFind").ConversationFind>>;
  readonly historyActions: Readonly<Record<string, import("./historyAction").HistoryAction>>;
  readonly historyBySession: Readonly<
    Record<string, { readonly cursor: number; readonly epoch: number; readonly failed?: boolean }>
  >;
  readonly sessionBlockLruOrder: readonly string[];
  readonly unreadBySession: Readonly<Record<string, number>>;
  readonly processedIdempotencyKeys: Readonly<Record<string, true>>;
  readonly projectRootPreview: {
    readonly dir: string;
    readonly root: string;
    readonly branch: string;
    readonly isGitRepo: boolean;
  } | null;
  readonly approvalsById: Readonly<Record<string, AuthoritativeApprovalRecord>>;
  readonly usageBySession: Readonly<Record<string, SessionContextUsage>>;
  readonly turnDurationMsByTurnId: Readonly<Record<string, number>>;
  readonly threadsBySession: Readonly<Record<string, readonly SessionThreadSummary[]>>;
  readonly projectMemoryByProjectId: Readonly<Record<string, ProjectMemoryEntry>>;
  readonly projectArtifactsByProjectId: Readonly<Record<string, readonly ProjectArtifactSummary[]>>;
  readonly selectedArtifactPath: string | null;
  readonly selectedArtifactContent: string | null;
  readonly selectedArtifactMediaType: string | null;
  readonly selectedArtifactTruncated: boolean;
  readonly selectedArtifactLoading: boolean;
  readonly selectedArtifactError: string | null;
  readonly ptySessionsById: Readonly<Record<string, PtySessionSummary>>;
  readonly activePtySessionId: string | null;
  readonly terminalSources: ReadonlyMap<string, import("./navigationTypes").SourceList>;
  readonly ptyStarting: ReadonlyMap<string, "opening" | "failed">;
  readonly ptyConnection: "checking" | "ready" | "failed";
  readonly ptyAvailable: boolean;
  readonly browserDeviceDefault: boolean;
  readonly browserMarkersHidden: boolean;
  readonly browserLibrary: import("./browserLibrary").Library;
  readonly browserTabs: readonly BrowserSlotTab[];
  readonly activeBrowserTabId: string | null;
  readonly browserAgentActive: boolean;
  readonly browserAvailable: boolean;
  readonly browserOverlays: ReadonlySet<string>;
  readonly browserCookieDialogOpen: boolean;
  readonly browserCookieBusy: boolean;
  readonly connector: ConnectorSnapshotSummary;
  readonly sidebarEnvFilter: SidebarEnvFilter;
  readonly quickPairModalOpen: boolean;
  readonly connectorPairingBusy: boolean;
  readonly connectorRemoteLoading: boolean;
  readonly connectorRemotePage: number;
  readonly connectorRemoteHasMore: boolean;
  readonly connectorRemoteError: string | null;
}

export type StaveStoreApi = StoreApi<StaveState>;
