import type {
  GitBranchInfo,
  GitBranchSummary,
  GitBranchesResponse,
  GitCommitEntry,
  GitCommitSummary,
  GitFileStatus,
  GitFileStatusSummary,
  GitHubCheckRun,
  GitHubCheckRunSummary,
  GitHubPrStatusSummary,
  GitHubPullRequestStatusResponse,
  GitLogAndSyncResponse,
  GitStashEntry,
  GitStashResponse,
  GitStashSummary,
  GitStatusResponse,
  GitStatusSummary,
  ListeningPortEntry,
  ListeningPortSummary,
  PortsListResponse,
  ProjectConfigResponse,
  ProjectConfigRunScriptResponse,
  ProjectConfigScript,
  ProjectConfigScriptPhase,
  ProjectConfigScriptSummary,
  ProjectConfigSummary,
  ProjectScriptRunResult,
} from "@solir/protocol";

const SCRIPT_PHASE_MAP: Readonly<Record<string, ProjectConfigScriptPhase>> = {
  setup: "setup",
  archive: "archive",
  scripts: "scripts",
};

function normalizeScriptPhase(
  raw: string,
  fallback: ProjectConfigScriptPhase
): ProjectConfigScriptPhase {
  return SCRIPT_PHASE_MAP[raw.trim().toLowerCase()] ?? fallback;
}

function mapGitFileStatus(pb: GitFileStatus): GitFileStatusSummary {
  return {
    path: pb.path,
    stagedCode: pb.stagedCode,
    unstagedCode: pb.unstagedCode,
    untracked: pb.untracked,
    conflicted: pb.conflicted,
    additions: pb.additions,
    deletions: pb.deletions,
  };
}

export function mapGitStatusResponse(pb: GitStatusResponse): GitStatusSummary {
  return {
    isGitRepo: pb.isGitRepo,
    branch: pb.branch,
    upstream: pb.upstream,
    ahead: pb.ahead,
    behind: pb.behind,
    headSha: pb.headSha,
    files: pb.files.map(mapGitFileStatus),
    stashCount: pb.stashCount,
  };
}

function mapGitBranchInfo(pb: GitBranchInfo): GitBranchSummary {
  return {
    name: pb.name,
    current: pb.current,
    upstream: pb.upstream,
    headSha: pb.headSha,
    merged: pb.merged,
    unmergedCommits: pb.unmergedCommits,
  };
}

interface MappedGitBranchesResult {
  readonly currentBranch: string;
  readonly branches: readonly GitBranchSummary[];
  readonly refusedUnmergedWork: boolean;
  readonly detail: string;
}

export function mapGitBranchesResponse(pb: GitBranchesResponse): MappedGitBranchesResult {
  return {
    currentBranch: pb.currentBranch,
    branches: pb.branches.map(mapGitBranchInfo),
    refusedUnmergedWork: pb.refusedUnmergedWork,
    detail: pb.detail,
  };
}

function mapGitStashEntry(pb: GitStashEntry): GitStashSummary {
  return {
    ref: pb.ref,
    message: pb.message,
    createdAt: pb.createdAt,
  };
}

interface MappedGitStashResult {
  readonly entries: readonly GitStashSummary[];
  readonly detail: string;
}

export function mapGitStashResponse(pb: GitStashResponse): MappedGitStashResult {
  return {
    entries: pb.entries.map(mapGitStashEntry),
    detail: pb.detail,
  };
}

function mapGitCommitEntry(pb: GitCommitEntry): GitCommitSummary {
  return {
    sha: pb.sha,
    shortSha: pb.shortSha,
    subject: pb.subject,
    author: pb.author,
    authoredAt: pb.authoredAt,
  };
}

interface MappedGitLogAndSyncResult {
  readonly commits: readonly GitCommitSummary[];
  readonly detail: string;
}

export function mapGitLogAndSyncResponse(pb: GitLogAndSyncResponse): MappedGitLogAndSyncResult {
  return {
    commits: pb.commits.map(mapGitCommitEntry),
    detail: pb.detail,
  };
}

function mapProjectConfigScript(
  pb: ProjectConfigScript,
  fallbackPhase: ProjectConfigScriptPhase = "scripts"
): ProjectConfigScriptSummary {
  return {
    name: pb.name,
    command: pb.command,
    phase: normalizeScriptPhase(pb.phase, fallbackPhase),
    contentSha256: pb.contentSha256,
    trusted: pb.trusted,
  };
}

export function mapProjectConfigResponse(pb: ProjectConfigResponse): ProjectConfigSummary {
  return {
    projectId: pb.projectId,
    configPath: pb.configPath,
    found: pb.found,
    verificationRunId: pb.verificationRunId,
    verifiedCommit: pb.verifiedCommit,
    setupScripts: pb.setupScripts.map((entry) => mapProjectConfigScript(entry, "setup")),
    archiveScripts: pb.archiveScripts.map((entry) => mapProjectConfigScript(entry, "archive")),
    namedScripts: pb.namedScripts.map((entry) => mapProjectConfigScript(entry, "scripts")),
    declaredPorts: [...pb.declaredPorts],
    requireQualityGate: pb.requireQualityGate,
    defaultCli: pb.defaultCli,
    defaultModel: pb.defaultModel,
    defaultProfile: pb.defaultProfile,
  };
}

export function mapProjectConfigRunScriptResponse(
  pb: ProjectConfigRunScriptResponse
): ProjectScriptRunResult {
  return {
    scriptName: pb.scriptName,
    exitCode: pb.exitCode,
    stdout: pb.stdout,
    stderr: pb.stderr,
    blockedUntrusted: pb.blockedUntrusted,
    durationMs: Number(pb.durationMs),
  };
}

function mapListeningPortEntry(pb: ListeningPortEntry): ListeningPortSummary {
  return {
    port: pb.port,
    address: pb.address,
    pid: pb.pid,
    command: pb.command,
    cwd: pb.cwd,
    projectId: pb.projectId,
    url: pb.url,
    ownedBySolir: pb.ownedBySolir,
  };
}

export function mapPortsListResponse(pb: PortsListResponse): readonly ListeningPortSummary[] {
  return pb.ports.map(mapListeningPortEntry);
}

function mapGitHubCheckRun(pb: GitHubCheckRun): GitHubCheckRunSummary {
  return {
    name: pb.name,
    status: pb.status,
    conclusion: pb.conclusion,
    detailsUrl: pb.detailsUrl,
  };
}

export function mapGitHubPrStatusResponse(
  pb: GitHubPullRequestStatusResponse
): GitHubPrStatusSummary {
  return {
    ghAvailable: pb.ghAvailable,
    hasPr: pb.hasPr,
    number: pb.number,
    title: pb.title,
    state: pb.state,
    url: pb.url,
    headBranch: pb.headBranch,
    baseBranch: pb.baseBranch,
    mergeable: pb.mergeable,
    reviewDecision: pb.reviewDecision,
    isDraft: pb.isDraft,
    checks: pb.checks.map(mapGitHubCheckRun),
    detail: pb.detail,
  };
}
