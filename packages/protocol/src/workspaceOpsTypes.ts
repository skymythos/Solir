export type GitBranchAction = "list" | "checkout" | "create" | "delete";
export type GitStashAction = "list" | "push" | "pop" | "drop";
export type GitLogAndSyncAction = "log" | "fetch" | "pull" | "push" | "repack";
export type ProjectConfigScriptPhase = "setup" | "archive" | "scripts";

export interface GitFileStatusSummary {
  readonly path: string;
  readonly stagedCode: string;
  readonly unstagedCode: string;
  readonly untracked: boolean;
  readonly conflicted: boolean;
  readonly additions: number;
  readonly deletions: number;
}

export interface GitStatusSummary {
  readonly isGitRepo: boolean;
  readonly branch: string;
  readonly upstream: string;
  readonly ahead: number;
  readonly behind: number;
  readonly headSha: string;
  readonly files: readonly GitFileStatusSummary[];
  readonly stashCount: number;
}

export interface GitBranchSummary {
  readonly name: string;
  readonly current: boolean;
  readonly upstream: string;
  readonly headSha: string;
  readonly merged: boolean;
  readonly unmergedCommits: number;
}

export interface GitStashSummary {
  readonly ref: string;
  readonly message: string;
  readonly createdAt: string;
}

export interface GitCommitSummary {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly author: string;
  readonly authoredAt: string;
}

export interface ProjectConfigScriptSummary {
  readonly name: string;
  readonly command: string;
  readonly phase: ProjectConfigScriptPhase;
  readonly contentSha256: string;
  readonly trusted: boolean;
}

export interface ProjectConfigSummary {
  readonly verifiedCommit?: string;
  readonly verificationRunId?: string;
  readonly projectId: string;
  readonly configPath: string;
  readonly found: boolean;
  readonly setupScripts: readonly ProjectConfigScriptSummary[];
  readonly archiveScripts: readonly ProjectConfigScriptSummary[];
  readonly namedScripts: readonly ProjectConfigScriptSummary[];
  readonly requireQualityGate?: boolean;
  readonly declaredPorts: readonly number[];
  readonly defaultCli: string;
  readonly defaultModel: string;
  readonly defaultProfile: string;
}

export interface ProjectScriptRunResult {
  readonly scriptName: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly blockedUntrusted: boolean;
  readonly durationMs: number;
}

export interface ListeningPortSummary {
  readonly port: number;
  readonly address: string;
  readonly pid: number;
  readonly command: string;
  readonly cwd: string;
  readonly projectId: string;
  readonly url: string;
  readonly ownedBySolir: boolean;
}

export interface GitHubCheckRunSummary {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string;
  readonly detailsUrl: string;
}

export interface GitHubPrStatusSummary {
  readonly ghAvailable: boolean;
  readonly hasPr: boolean;
  readonly number: number;
  readonly title: string;
  readonly state: string;
  readonly url: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly mergeable: string;
  readonly reviewDecision: string;
  readonly isDraft: boolean;
  readonly checks: readonly GitHubCheckRunSummary[];
  readonly detail: string;
}

export interface StorageCleanupCategorySummary {
  readonly id: string;
  readonly label: string;
  readonly bytes: number;
  readonly itemCount: number;
  readonly safeDefault: boolean;
}

export interface StorageCleanupScanResult {
  readonly totalBytes: number;
  readonly categories: readonly StorageCleanupCategorySummary[];
}

export interface StorageCleanupRunResult {
  readonly bytesFreed: number;
  readonly itemsRemoved: number;
  readonly sessionsArchived: number;
  readonly indexRebuilt: boolean;
  readonly warnings: readonly string[];
}
