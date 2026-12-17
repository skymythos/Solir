import type { StoreApi } from "zustand/vanilla";
import type {
  ApprovalItem,
  AutomationSummary,
  CLIRuntimeInfo,
  ConnectorSnapshotSummary,
  ConversationDetailMode,
  DiffFileSummary,
  EmployeeSummary,
  ExecutionEnvironmentName,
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
  StreamBlock,
  ToolEntrySummary,
  WorkspaceFileNode,
  WorkspaceLayoutMode,
  WorkspaceProject,
  WorkspaceTabDescriptor,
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
import type { AdeModeId, PinnedDestinationId } from "./adeModes";
import type { StaveBlockStoreState } from "./blockDescriptors";
import type { StaveConnectorExtrasState } from "./connectorExtrasState";
import type { StaveExtensibilityState } from "./extensibilityState";
import type { StaveOrchestrationState } from "./orchestrationState";
import type { StaveRemoteAndDelightState } from "./remoteAndDelightState";
import type { StaveWorkspaceOpsState } from "./workspaceOpsState";
import type { SessionBookmarksMap } from "./sessionBookmarks";

export type PrimaryTab = "chat" | "automation" | "employees" | "market" | "settings";
export type WorkbenchTab =
  | "files"
  | "diff"
  | "tasks"
  | "p2p"
  | "terminal"
  | "browser"
  | "threads"
  | "sidechat";
export type SettingsSection =
  | "maas"
  | "appearance"
  | "isolation"
  | "archive"
  | "audit"
  | "hooks"
  | "p2p"
  | "connector";
export type BrowserPartitionMode = "user" | "sandbox_preview";
export type SidebarEnvFilter = "all" | "local" | "remote";

export type BrowserBoundsRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export interface BrowserSlotTab {
  readonly tabId: string;
  readonly mode: BrowserPartitionMode;
  readonly url: string;
  readonly title: string;
  readonly partition: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly isLoading: boolean;
  readonly suspended: boolean;
  readonly agentActive: boolean;
  readonly blockedReason?: string;
  readonly snapshotDataUrl?: string | null;
}

export interface BrowserAnnotationItem {
  readonly id: string;
  readonly tabId: string;
  readonly url: string;
  readonly selector: string;
  readonly tagName: string;
  readonly textExcerpt: string;
  readonly rect: BrowserBoundsRect;
  readonly comment: string;
  readonly thumbnailDataUrl?: string;
  readonly createdAt: string;
}

export interface ChromeProfileInfo {
  readonly id: string;
  readonly name: string;
  readonly email?: string;
}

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
    StaveBlockStoreState,
    StaveConnectorExtrasState,
    StaveOrchestrationState,
    StaveExtensibilityState,
    StaveRemoteAndDelightState,
    StaveWorkspaceOpsState {
  readonly connected: boolean;
  readonly runtimeMode: "live" | "demo";
  readonly activeTab: PrimaryTab;
  readonly activeSessionId: string;
  readonly activeProjectId: string | null;
  readonly selectedCli: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
  readonly composerAttachments: readonly string[];
  readonly composerMountedSkills: readonly string[];
  readonly composerMountedMcps: readonly string[];
  readonly themePreference: ThemePreference;
  readonly conversationDetailMode: ConversationDetailMode;
  readonly followUpQueueMode: FollowUpQueueMode;
  readonly localePreference: LocalePreference;
  readonly resolvedLocale: SupportedLocale;
  readonly localePrefSeq: number;
  readonly searchQuery: string;
  readonly sidebarOpenDesktop: boolean;
  readonly mobileDrawerOpen: boolean;
  readonly workbenchOpen: boolean;
  readonly workbenchTab: WorkbenchTab;
  readonly sideChatOpen: boolean;
  readonly spotlightOpen: boolean;
  readonly newProjectDialogOpen: boolean;
  readonly newProjectName: string;
  readonly newProjectDir: string;
  readonly newProjectDirs: readonly string[];
  readonly employeeEditorOpen: boolean;
  readonly editingEmployeeId: string | null;
  readonly automationEditorOpen: boolean;
  readonly editingAutomationId: string | null;
  readonly composerDraftSeed: string;
  readonly composerDraftNonce: number;
  readonly composerQuote: ComposerQuote | null;
  readonly composerQuoteNonce: number;
  readonly settingsDialogOpen: boolean;
  readonly settingsSection: SettingsSection;
  readonly activeApprovalModalId: string | null;
  readonly toastMessage: string | null;
  readonly isStreaming: boolean;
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
  readonly diffs: readonly DiffFileSummary[];
  readonly files: readonly WorkspaceFileNode[];
  readonly selectedFilePath: string | null;
  readonly selectedFileContent: string | null;
  readonly selectedFileHighlightLine: number | null;
  readonly selectedFileLoading: boolean;
  readonly selectedFileError: string | null;
  readonly clis: readonly CLIRuntimeInfo[];
  readonly maas: MaasStateSnapshot;
  readonly maasBusyAction: string | null;
  readonly skills: readonly SkillInfo[];
  readonly mcpServers: readonly MCPServerInfo[];
  readonly p2p: P2PStatus;
  readonly daemonEpoch: number;
  readonly topicCursors: Readonly<Record<number, TopicCursorState>>;
  readonly replayPendingByTopic: Readonly<Record<number, true>>;
  readonly workspaceTabs: readonly WorkspaceTabDescriptor[];
  readonly activeWorkspaceTabId: string;
  readonly workspaceLayoutMode: WorkspaceLayoutMode;
  readonly fullComposerCollapsed: boolean;
  readonly closedTabUndoStack: readonly WorkspaceTabDescriptor[];
  readonly adeMode: AdeModeId;
  readonly pinnedDestinations: readonly PinnedDestinationId[];
  readonly activeDestination: PinnedDestinationId;
  readonly reviewRailOpen: boolean;
  readonly worktreesByProjectId: Readonly<Record<string, readonly WorktreeSummary[]>>;
  readonly activeWorktreePathByProjectId: Readonly<Record<string, string>>;
  readonly worktreeBusy: boolean;

  readonly bookmarkedBlockIdsBySession: SessionBookmarksMap;
  readonly lastEpochBySession: Readonly<Record<string, number>>;
  readonly lastSeqBySession: Readonly<Record<string, number>>;
  readonly loadedSessionIds: Readonly<Record<string, true>>;
  readonly loadingSessionIds: Readonly<Record<string, true>>;
  readonly sessionBlockLruOrder: readonly string[];
  readonly unreadBySession: Readonly<Record<string, number>>;
  readonly processedIdempotencyKeys: Readonly<Record<string, true>>;
  readonly cliLockedBySession: Readonly<Record<string, true>>;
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
  readonly sideChatBlocks: readonly StreamBlock[];
  readonly ptySessionsById: Readonly<Record<string, PtySessionSummary>>;
  readonly activePtySessionId: string | null;
  readonly ptyAvailable: boolean;
  readonly browserTabs: readonly BrowserSlotTab[];
  readonly activeBrowserTabId: string | null;
  readonly browserAgentActive: boolean;
  readonly browserAvailable: boolean;
  readonly browserAnnotationMode: boolean;
  readonly browserAnnotations: readonly BrowserAnnotationItem[];
  readonly chromeProfiles: readonly ChromeProfileInfo[];
  readonly browserCookieDialogOpen: boolean;
  readonly browserCookieBusy: boolean;
  readonly connector: ConnectorSnapshotSummary;
  readonly composerTargetEnv: ExecutionEnvironmentName;
  readonly composerTargetClusterId: string;
  readonly sidebarEnvFilter: SidebarEnvFilter;
  readonly quickPairModalOpen: boolean;
  readonly connectorPairingBusy: boolean;
  readonly connectorRemoteLoading: boolean;
  readonly connectorRemotePage: number;
  readonly connectorRemoteHasMore: boolean;
  readonly connectorRemoteError: string | null;
}

export type StaveStoreApi = StoreApi<StaveState>;
