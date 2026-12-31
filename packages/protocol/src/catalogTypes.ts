import type { AgentCapabilities } from "./generated/solir/clef/v1/sessions_pb";

export interface CLIRuntimeInfo {
  readonly capabilities?: Readonly<AgentCapabilities>;
  readonly id: string;
  readonly name: string;
  readonly cmd: string;
  readonly path: string;
  readonly ver: string;
  readonly auth: string;
  readonly roleHint: string;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly defaultEffort: string;
  readonly effortLevels: readonly string[];
  readonly modelEffortLevels: Readonly<Record<string, readonly string[]>>;
  readonly defaultContextWindow?: number;
  readonly modelContextWindows?: Readonly<Record<string, number>>;
  readonly mode: string;
  readonly providerId?: string;
  readonly providerName?: string;
  readonly supportsMaas: boolean;
  readonly enabled: boolean;
  readonly ping: string;
  readonly found: boolean;
}

export interface SkillInfo {
  readonly id: string;
  readonly name: string;
  readonly short: string;
  readonly dirs: readonly string[];
  readonly source: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly cliSync: readonly string[];
  readonly trigger: string;
  readonly rules: readonly string[];
  readonly boundEmployees: readonly string[];
  readonly desc: string;
}

export interface MCPServerInfo {
  readonly id: string;
  readonly name: string;
  readonly sourceType: string;
  readonly command?: string;
  readonly args?: readonly string[];
  readonly url?: string;
  readonly enabled: boolean;
  readonly source: string;
}

export interface SessionThreadSummary {
  readonly id: string;
  readonly title: string;
  readonly cli: string;
  readonly model?: string;
  readonly effort?: string;
  readonly employeeName?: string;
  readonly worktreePath?: string;
  readonly worktreeMode?: string;
  readonly branch: string;
  readonly status: string;
  readonly reviewState?: string;
  readonly diffSummary?: string;
  readonly diffFileCount: number;
  readonly added: number;
  readonly deleted: number;
  readonly prompt?: string;
  readonly output?: string;
  readonly error?: string;
  readonly exitCode?: number;
  readonly updatedAt: string;
}

export interface SessionContextUsage {
  readonly cli: string;
  readonly model: string;
  readonly inputTokens: number;
  readonly cachedTokens: number;
  readonly cacheWriteTokens?: number;
  readonly outputTokens: number;
  readonly usedTokens: number;
  readonly contextWindow: number;
  readonly costUsd?: number;
  readonly source: "reported" | "estimated";
}

export interface SessionSearchHitSummary {
  readonly blockId?: string;
  readonly eventSeq?: number;
  readonly epoch?: number;
  readonly sessionId: string;
  readonly title: string;
  readonly cli: string;
  readonly snippet: string;
  readonly updatedAtUnix: number;
}

export interface SessionMcpUsage {
  readonly server: string;
  readonly callCount: number;
  readonly tools: readonly string[];
  readonly hasError: boolean;
  readonly active: boolean;
  readonly mounted: boolean;
}

export type MaasConnectorType = "apigo" | "skymythos" | "generic" | "decision";

export type MaasGatewayKind = "auto" | "apigo" | "generic";
export type CLIRoutingConfig = MaasCliRouting;
export type MaasModel = MaasModelEntry;

export interface MaasModelEntry {
  readonly id: string;
  readonly name: string;
  readonly family: string;
  readonly ownedBy?: string;
  readonly contextWindow: number;
  readonly protocols: readonly string[];
  readonly vision?: boolean;
  readonly reasoning?: boolean;
}

export interface MaasProviderSummary {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly rootUrl?: string;
  readonly apiKeyPreview: string;
  readonly maskedApiKey?: string;
  readonly hasApiKey: boolean;
  readonly connectorType: MaasConnectorType;
  readonly gatewayKind: MaasGatewayKind;
  readonly detectedKind?: string;
  readonly enabled: boolean;
  readonly models: readonly MaasModelEntry[];
  readonly cliAssignments: Readonly<Record<string, readonly string[]>>;
  readonly modelProtocols: Readonly<Record<string, string>>;
  readonly lastSyncedAt: string;
  readonly lastError: string;
  readonly lastSyncError?: string;
}

export interface MaasCliRouting {
  readonly cli: string;
  readonly mode: "native" | "maas";
  readonly providerId: string;
  readonly providerName: string;
  readonly defaultModel: string;
}

export interface MaasStateSnapshot {
  readonly providers: readonly MaasProviderSummary[];
  readonly cliRouting: Readonly<Record<string, MaasCliRouting>>;
  readonly decisionRevision?: number;
  readonly decisionPolicies?: readonly MaasDecisionPolicy[];
  readonly decisionStats?: readonly MaasDecisionStat[];
  readonly repairGrants?: readonly MaasRepairGrant[];
}

export interface MaasDecisionRoute {
  readonly scenario: string;
  readonly mode: string;
  readonly providerId: string;
  readonly model: string;
}

export interface MaasDecisionPolicy {
  readonly projectId: string;
  readonly routes: readonly MaasDecisionRoute[];
}

export interface MaasRepairGrant {
  readonly sessionId: string;
  readonly url: string;
  readonly headSha: string;
}

export interface MaasDecisionStat extends MaasDecisionRoute {
  readonly projectId: string;
  readonly observations: number;
  readonly compared: number;
  readonly matches: number;
  readonly abstained: number;
  readonly failed: number;
  readonly lastStatus: string;
  readonly lastLatencyMs: number;
}

export interface ProjectMemoryState {
  readonly projectId: string;
  readonly content: string;
  readonly revision: string;
  readonly updatedAt: string;
}

export interface ProjectArtifactSummary {
  readonly path: string;
  readonly title: string;
  readonly mediaType: string;
  readonly size: number;
  readonly revision: string;
  readonly producerThreadId: string;
  readonly producerTitle: string;
  readonly updatedAt: string;
  readonly text: boolean;
}

export interface StreamBlockMeta {
  readonly command?: string;
  readonly durationMs?: number;
  readonly filePath?: string;
  readonly added?: number;
  readonly deleted?: number;
  readonly approvalId?: string;
  readonly impactScope?: string;
  readonly channel?: string;
  readonly status?: "pending" | "approved" | "rejected";
  readonly attachmentUri?: string;
  readonly attachments?: readonly string[];
  readonly attachmentNames?: readonly string[];
  readonly responseIndex?: number;
  readonly responseCount?: number;
  readonly payloadOffloaded?: boolean;
  readonly isError?: boolean;
  readonly model?: string;
  readonly surfaceId?: string;
  readonly catalogId?: string;
  readonly protocolVersion?: string;
  readonly turnId?: string;
  readonly sourceSessionId?: string;
  readonly phase?: string;
  readonly toolKind?: string;
  readonly exitCode?: number;
  readonly hasExitCode?: boolean;
  readonly cwd?: string;
  readonly toolStatus?: string;
  readonly checkpointId?: string;
  readonly eventSeq?: number;
  readonly hasGitCheckpoint?: boolean;
  readonly idempotencyKey?: string;
}

export interface SessionRevertResult {
  readonly sessionId: string;
  readonly revertedSeq: number;
  readonly restoredTreeSha: string;
  readonly filesRestored: number;
  readonly restoredPrompt: string;
  readonly gitReverted: boolean;
  readonly chatReverted: boolean;
}
