import type {
  GitBranchSummary,
  GitCommitSummary,
  GitHubPrStatusSummary,
  GitStashSummary,
  GitStatusSummary,
  HostAppEntrySummary,
  ListeningPortSummary,
  ProjectConfigSummary,
  ProjectScriptRunResult,
  StorageCleanupRunResult,
  StorageCleanupScanResult,
} from "@solir/protocol";

export interface StaveSelectedFileOpsState {
  readonly selectedFileRevision: string | null;
  readonly selectedFileMediaType: string | null;
  readonly selectedFileIsBinary: boolean;
  readonly selectedFileRawBytes: Uint8Array | null;
  readonly selectedFileSaving: boolean;
  readonly selectedFileConflict: string | null;
}

export interface StaveWorkspaceOpsState extends StaveSelectedFileOpsState {
  readonly gitStatus: GitStatusSummary | null;
  readonly gitBranches: readonly GitBranchSummary[];
  readonly gitStashes: readonly GitStashSummary[];
  readonly gitCommits: readonly GitCommitSummary[];
  readonly gitBusy: boolean;
  readonly gitLastDetail: string | null;
  readonly projectConfig: ProjectConfigSummary | null;
  readonly projectScriptResult: ProjectScriptRunResult | null;
  readonly projectScriptBusy: boolean;
  readonly listeningPorts: readonly ListeningPortSummary[];
  readonly portsLoading: boolean;
  readonly githubPrStatus: GitHubPrStatusSummary | null;
  readonly githubPrLoading: boolean;
  readonly hostApps: readonly HostAppEntrySummary[];
  readonly hostAppsDiscoveryGranted: boolean;
  readonly storageCleanupScan: StorageCleanupScanResult | null;
  readonly storageCleanupBusy: boolean;
  readonly lastStorageCleanupResult: StorageCleanupRunResult | null;
}

export const INITIAL_SELECTED_FILE_OPS_STATE: StaveSelectedFileOpsState = {
  selectedFileRevision: null,
  selectedFileMediaType: null,
  selectedFileIsBinary: false,
  selectedFileRawBytes: null,
  selectedFileSaving: false,
  selectedFileConflict: null,
};

export const INITIAL_WORKSPACE_OPS_STATE: StaveWorkspaceOpsState = {
  ...INITIAL_SELECTED_FILE_OPS_STATE,
  gitStatus: null,
  gitBranches: [],
  gitStashes: [],
  gitCommits: [],
  gitBusy: false,
  gitLastDetail: null,
  projectConfig: null,
  projectScriptResult: null,
  projectScriptBusy: false,
  listeningPorts: [],
  portsLoading: false,
  githubPrStatus: null,
  githubPrLoading: false,
  hostApps: [],
  hostAppsDiscoveryGranted: false,
  storageCleanupScan: null,
  storageCleanupBusy: false,
  lastStorageCleanupResult: null,
};
