// @solir/protocol — Clef Protobuf Wire Protocol & Domain Contracts
// Single Source of Truth generated from `proto/solir/clef/v1/*.proto` via `buf`.

import type { ExecutionEnvironmentName } from "./connectorTypes";

export type StreamBlockKind =
  | "text"
  | "thinking"
  | "tool_call"
  | "diff"
  | "approval"
  | "artifact"
  | "notice"
  | "a2ui";

export type StreamBlockRole = "user" | "assistant" | "system";
export type ApprovalStatus = "pending" | "approved" | "rejected";
export type PermissionModeName = "strict" | "standard" | "auto";
export type RiskLevelName = "high" | "critical";
export type GrantScopeName = "once" | "project" | "deny";
export type PathAccessName = "read_only" | "read_write";
export type ToolSourceName = "none" | "sandbox" | "host" | "custom_path";
export type PtyProfileName = "sandboxed" | "host_shell";
export type {
  ConnectorClusterProfileSummary,
  ConnectorConnectionStateName,
  ConnectorDirectorySummary,
  ConnectorSnapshotSummary,
  ExecutionEnvironmentName,
} from "./connectorTypes";

export interface PtySessionSummary {
  readonly sessionId: string;
  readonly projectId: string;
  readonly cwd: string;
  readonly profile: PtyProfileName;
  readonly cols: number;
  readonly rows: number;
  readonly running: boolean;
  readonly sandboxAutoAllow: boolean;
  readonly createdAtMs: number;
}

export interface StreamBlock {
  readonly id: string;
  readonly sessionId: string;
  readonly role: StreamBlockRole;
  readonly kind: StreamBlockKind;
  readonly title?: string;
  readonly content: string;
  readonly cli?: string;
  readonly streaming?: boolean;
  readonly collapsed?: boolean;
  readonly meta?: {
    readonly command?: string;
    readonly durationMs?: number;
    readonly filePath?: string;
    readonly added?: number;
    readonly deleted?: number;
    readonly approvalId?: string;
    readonly impactScope?: string;
    readonly channel?: string;
    readonly status?: ApprovalStatus;
    readonly attachmentUri?: string;
    readonly attachments?: readonly string[];
    readonly isError?: boolean;
    readonly model?: string;
    readonly surfaceId?: string;
    readonly catalogId?: string;
    readonly protocolVersion?: string;
  };
  readonly createdAt: string;
}

export interface EventEnvelope {
  readonly sessionId: string;
  readonly epoch: number;
  readonly seq: number;
  readonly type: string;
  readonly blockId?: string;
  readonly blockKind?: StreamBlockKind;
  readonly idempotencyKey?: string;
  readonly attachmentUri?: string;
  readonly payload?: Record<string, unknown>;
  readonly createdAt: string;
}

export interface SessionSummary {
  readonly id: string;
  readonly title: string;
  readonly projectId?: string;
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly agentProfileId?: string;
  readonly sandboxProfileId?: string;
  readonly parentSessionId?: string;
  readonly cli: string;
  readonly model?: string;
  readonly effort?: string;
  readonly permissionMode: PermissionModeName;
  readonly epoch: number;
  readonly lastSeq: number;
  readonly eventCount: number;
  readonly pendingApproval: boolean;
  readonly updatedAt: string;
  readonly archived?: boolean;
  readonly baseCommit?: string;
  readonly worktreeMode?: string;
  readonly executionEnv?: ExecutionEnvironmentName;
  readonly clusterId?: string;
  readonly remoteWorkspaceId?: string;
  readonly remoteProjectRole?: string;
  readonly pinned?: boolean;
}

export interface WorkspaceProject {
  readonly id: string;
  readonly name: string;
  readonly dir: string;
  readonly dirs?: readonly string[];
  readonly branch: string;
  readonly coordinatorCli: string;
  readonly isGitRepo: boolean;
  readonly archived: boolean;
  readonly mainSessionId?: string;
  readonly executionEnv?: ExecutionEnvironmentName;
  readonly clusterId?: string;
  readonly remoteWorkspaceId?: string;
  readonly boundDirectoryIds?: readonly string[];
}

export type WorkspaceLayoutMode = "chat" | "split" | "full";

export interface WorkspaceTabDescriptor {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly targetId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly pinned?: boolean;
  readonly order: number;
  readonly isPreview?: boolean;
  readonly openerTabId?: string;
}

export interface WorktreeSummary {
  readonly id: string;
  readonly projectId: string;
  readonly path: string;
  readonly branch: string;
  readonly headSha: string;
  readonly isMain: boolean;
  readonly dirty: boolean;
}

export interface AgentProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly description: string;
  readonly defaultModelId: string;
  readonly systemPrompt?: string;
  readonly completedCount: number;
}

export type EmployeeSummary = AgentProfileSummary;

export interface AutomationSummary {
  readonly id: string;
  readonly name: string;
  readonly projectId?: string;
  readonly toolId: string;
  readonly prompt: string;
  readonly schedule: string;
  readonly enabled: boolean;
  readonly lastRunAt?: string;
}

export interface DiffFileSummary {
  readonly path: string;
  readonly added: number;
  readonly deleted: number;
  readonly patch: string;
}

export interface WorkspaceFileNode {
  readonly path: string;
  readonly name: string;
  readonly kind: "file" | "directory";
  readonly size: number;
  readonly language?: string;
}

export interface ApprovalItem {
  readonly id: string;
  readonly taskId: string;
  readonly sessionId: string;
  readonly projectId?: string;
  readonly riskLevel: RiskLevelName;
  readonly title: string;
  readonly action: string;
  readonly impactScope: string;
  readonly channel: string;
  readonly status: ApprovalStatus;
  readonly grantScope?: GrantScopeName;
  readonly createdAt: string;
}

export interface SandboxProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly homePath: string;
}

export interface PathGrantSummary {
  readonly path: string;
  readonly access: PathAccessName;
  readonly scope: GrantScopeName;
  readonly projectId?: string;
}

export interface DomainRuleSummary {
  readonly host: string;
  readonly scope: GrantScopeName;
  readonly projectId?: string;
}

export interface DiscoveryAccessState {
  readonly allowPathScan: boolean;
  readonly allowAuthCheck: boolean;
  readonly grantedAtUnix: number;
}

export interface ComputerUsePolicyState {
  readonly enabled: boolean;
  readonly updatedAtUnix: number;
  readonly permissionMode: "standard";
}

export interface SandboxState {
  readonly rootPath: string;
  readonly isCustomRoot: boolean;
  readonly driver: "os_native" | "microvm_reserved";
  readonly activeProfileId: string;
  readonly profiles: readonly SandboxProfileSummary[];
  readonly pathGrants: readonly PathGrantSummary[];
  readonly domainRules: readonly DomainRuleSummary[];
  readonly defaultDomains: readonly string[];
  readonly protectedPaths: readonly string[];
  readonly discovery: DiscoveryAccessState;
  readonly computerUse: ComputerUsePolicyState;
  readonly sandboxAutoAllow?: boolean;
}

export interface ToolInstallOption {
  readonly kind: "official_binary" | "mise" | "homebrew" | "npm" | "cargo";
  readonly label: string;
  readonly command: string;
  readonly available: boolean;
}

export interface ToolEntrySummary {
  readonly id: string;
  readonly name: string;
  readonly installed: boolean;
  readonly source: ToolSourceName;
  readonly binaryPath: string;
  readonly customPath: string;
  readonly version: string;
  readonly authenticated: boolean;
  readonly loginHint: string;
  readonly installMethods: readonly ToolInstallOption[];
}

export interface P2PStatus {
  readonly product: string;
  readonly architecture: string;
  readonly transport: string;
  readonly mode: string;
  readonly byoRelayUrl: string;
  readonly pqcHandshake: string;
  readonly pqcUpdater: string;
  readonly nodeId?: string;
}

export * from "./catalogTypes";
export * from "./orchestrationTypes";
export * from "./clefReexports";
