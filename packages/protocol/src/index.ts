// @solir/protocol — Clef Protobuf Wire Protocol & Domain Contracts
// Single Source of Truth generated from `proto/solir/clef/v1/*.proto` via `buf`.

import type { StreamBlockMeta } from "./catalogTypes";
import type { ExecutionEnvironmentName } from "./connectorTypes";
import type { GrantScopeName } from "./sandboxToolTypes";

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
export type PtyProfileName = "sandboxed" | "host_shell";
export type ConversationDetailMode = "STEPS_COMMANDS" | "STEPS_PROSE";
export type CollaborationModeName = "default" | "plan";
export type FollowUpQueueMode = "steer" | "queue";

export interface UserInputOptionItem {
  readonly label: string;
  readonly description: string;
}

export interface UserInputQuestionItem {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly allowOther: boolean;
  readonly maskInput: boolean;
  readonly multiSelect: boolean;
  readonly options: readonly UserInputOptionItem[];
}

export interface PendingUserInputPrompt {
  readonly requestId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly questions: readonly UserInputQuestionItem[];
}
export type {
  ConnectorBrowserModeName,
  ConnectorCapabilitiesSummary,
  ConnectorClusterProfileSummary,
  ConnectorConnectionStateName,
  ConnectorDeepLinkPrefill,
  ConnectorDirectorySummary,
  ConnectorMaterialItemSummary,
  ConnectorMaterialKind,
  ConnectorMaterialsExportReceipt,
  ConnectorMaterialsPushReceipt,
  ConnectorMaterialsScanSummary,
  ConnectorSnapshotSummary,
  ExecutionEnvironmentName,
} from "./connectorTypes";

export interface PtySessionSummary {
  readonly replacesSessionId?: string;
  readonly ownerSessionId?: string;
  readonly sourceKey?: string;
  readonly hasInput?: boolean;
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
  readonly meta?: StreamBlockMeta;
  readonly createdAt: string;
}

export interface BlockStructuralDescriptor {
  readonly eventSeq?: number;
  readonly id: string;
  readonly role: StreamBlockRole;
  readonly kind: StreamBlockKind;
  readonly title?: string;
  readonly phase?: string;
  readonly turnId?: string;
  readonly toolKind?: string;
  readonly toolStatus?: string;
  readonly streaming: boolean;
  readonly filePath?: string;
  readonly isError: boolean;
  readonly command?: string;
  readonly durationMs?: number;
  readonly added?: number;
  readonly deleted?: number;
  readonly status?: ApprovalStatus;
  readonly exitCode?: number;
  readonly hasExitCode?: boolean;
  readonly createdAt?: string;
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
  readonly workspaceId?: string;
  readonly compactReady?: boolean;
  readonly agentCapabilities?: import("./catalogTypes").CLIRuntimeInfo["capabilities"];
  readonly goal?: import("./clefReexports").SessionGoal;
  readonly goalVersion?: number;
  readonly latestRun?: import("./clefReexports").TurnEvent;
  readonly revision?: string;
  readonly verifiedChange?: import("./orchestrationTypes").VerifiedChangeSummary;
  readonly id: string;
  readonly title: string;
  readonly projectId?: string;
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly agentProfileId?: string;
  readonly sandboxProfileId?: string;
  readonly parentSessionId?: string;
  readonly sideChat?: boolean;
  readonly parentSeq?: number;
  readonly parentEpoch?: number;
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
  readonly baselineRevision?: string;
  readonly worktreeMode?: string;
  readonly executionEnv?: ExecutionEnvironmentName;
  readonly clusterId?: string;
  readonly sshHostId?: string;
  readonly remoteWorkspaceId?: string;
  readonly remoteProjectRole?: string;
  readonly pinned?: boolean;
  readonly source?: string;
  readonly returnRoutePluginId?: string;
  readonly returnRouteActive?: boolean;
  readonly boundPrUrls?: readonly string[];
  readonly threadResolution?: import("./clefReexports").ThreadResolution;
  readonly threadPullRequests?: readonly import("./clefReexports").ThreadPullRequest[];
  readonly inboxHandledAt?: string;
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
  readonly sshHostId?: string;
  readonly remoteWorkspaceId?: string;
  readonly boundDirectoryIds?: readonly string[];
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
  readonly triggerKind?: string;
  readonly precheckCmd?: string;
  readonly maxConcurrency?: number;
  readonly wakeSettleSec?: number;
  readonly triggerFilter?: string;
}

export interface DiffFileSummary {
  readonly generated?: boolean;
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

export * from "./sandboxToolTypes";
export * from "./catalogTypes";
export * from "./orchestrationTypes";
export * from "./extensibilityTypes";
export * from "./remoteTypes";
export * from "./workspaceOpsTypes";
export * from "./clefReexports";
export * from "./clefWorkspaceOpsReexports";

export * from "./values";
