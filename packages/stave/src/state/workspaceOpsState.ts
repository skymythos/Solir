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
import type { CoordinationRequest, CoordinationSnapshot } from "../types/projectExecution";

export interface StaveWorkspaceOpsState {
  readonly coordinationSettings?: CoordinationSnapshot;
  readonly coordinationRequest?: CoordinationRequest;
  readonly coordinationDefaults?: CoordinationSnapshot;
  readonly coordinationDefaultsRequest?: CoordinationRequest;
  readonly gitStatus: GitStatusSummary | null;
  readonly gitBranches: readonly GitBranchSummary[];
  readonly gitStashes: readonly GitStashSummary[];
  readonly gitCommits: readonly GitCommitSummary[];
  readonly gitRequest?: {
    readonly id: string;
    readonly kind: string;
    readonly result: "pending" | "ok" | "failed";
  };
  readonly gitBusy: boolean;
  readonly gitLastDetail: string | null;
  readonly projectConfig: ProjectConfigSummary | null;
  readonly projectConfigRequest?: { readonly projectId: string };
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

export const INITIAL_WORKSPACE_OPS_STATE: StaveWorkspaceOpsState = {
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
