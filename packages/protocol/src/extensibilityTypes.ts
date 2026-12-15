export type AutomationTriggerKindName = "manual" | "cron" | "one_shot" | "git" | "file" | "im";

export type HookEventName =
  | "preModelRequest"
  | "postModelRequest"
  | "preToolUse"
  | "permissionRequest"
  | "postToolUse"
  | "preCompact"
  | "postCompact"
  | "sessionStart"
  | "sessionEnd"
  | "userPromptSubmit"
  | "subagentStart"
  | "subagentStop"
  | "stop"
  | "interrupt";

export type HookTrustStatusName = "managed" | "untrusted" | "trusted" | "modified";

export interface HookEntryItem {
  readonly id: string;
  readonly name: string;
  readonly event: HookEventName;
  readonly command: string;
  readonly args: readonly string[];
  readonly matcher?: string;
  readonly sourcePath: string;
  readonly contentSha256: string;
  readonly trustStatus: HookTrustStatusName;
  readonly enabled: boolean;
  readonly timeoutMs: number;
  readonly projectId?: string;
}

export interface HookTestResultItem {
  readonly hookId: string;
  readonly executed: boolean;
  readonly blockedUntrusted: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export interface AutomationRunRecordItem {
  readonly runId: string;
  readonly automationId: string;
  readonly sessionId?: string;
  readonly triggerKind: AutomationTriggerKindName;
  readonly status:
    | "dispatched"
    | "skipped_precheck"
    | "deferred_wake_settle"
    | "deferred_concurrency"
    | "failed";
  readonly precheckExitCode: number;
  readonly precheckOutput?: string;
  readonly startedAt: string;
  readonly finishedAt?: string;
}

export interface AutomationRunHistorySummary {
  readonly runs: readonly AutomationRunRecordItem[];
  readonly wakeSettleUntilUnixMs: number;
  readonly activeRuns: number;
}

export type PluginPanelSlotName = "sidebar_tab" | "workbench_tab" | "settings_card";

export type PluginConnectionStateName =
  | "unconfigured"
  | "disconnected"
  | "connecting"
  | "connected"
  | "auth_error"
  | "error";

export type PluginConfigFieldKind = "text" | "secret" | "select" | "toggle" | "string_list";

export interface PluginConfigFieldItem {
  readonly key: string;
  readonly labelKey: string;
  readonly descriptionKey?: string;
  readonly kind: PluginConfigFieldKind;
  readonly keychainRef?: string;
  readonly required: boolean;
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly options: readonly string[];
}

export interface PluginRuntimeStatusItem {
  readonly state: PluginConnectionStateName;
  readonly accountLabel?: string;
  readonly lastConnectedUnixMs: number;
  readonly lastError?: string;
  readonly registeredTools: readonly string[];
  readonly configuredRefs: Readonly<Record<string, boolean>>;
}

export interface PluginTestConnectionResultItem {
  readonly pluginId: string;
  readonly ok: boolean;
  readonly state: PluginConnectionStateName;
  readonly accountLabel?: string;
  readonly message?: string;
}

export interface PluginActionResultItem {
  readonly pluginId: string;
  readonly ok: boolean;
  readonly message?: string;
  readonly resultJson?: string;
}

export interface PluginPanelItem {
  readonly id: string;
  readonly title: string;
  readonly slot: PluginPanelSlotName;
  readonly summary: string;
  readonly a2uiSurfaceJson?: string;
  readonly actions: readonly string[];
}

export interface PluginActionResultSummary {
  readonly pluginId: string;
  readonly panelId: string;
  readonly action: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly a2uiSurfaceJson?: string;
  readonly durationMs: number;
}

export interface PluginEntryItem {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly author: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly signatureVerified: boolean;
  readonly signatureScheme: string;
  readonly permissionFingerprint: string;
  readonly capabilities: readonly string[];
  readonly pendingUpdateVersion?: string;
  readonly pendingCapabilities: readonly string[];
  readonly updateGrowsAccess: boolean;
  readonly workerEntrypoint?: string;
  readonly panels: readonly PluginPanelItem[];
  readonly installedAt?: string;
  readonly sourceManifestSha256?: string;
  readonly configSchema: readonly PluginConfigFieldItem[];
  readonly configValues: Readonly<Record<string, string>>;
  readonly runtimeStatus?: PluginRuntimeStatusItem;
}

export type ConfigImportSourceName = "claude" | "codex" | "antigravity" | "desktop";

export type ConfigImportCategoryName = "agents_md" | "skill" | "mcp_server" | "hook" | "memory";

export interface ConfigImportCandidateItem {
  readonly id: string;
  readonly source: ConfigImportSourceName;
  readonly category: ConfigImportCategoryName;
  readonly name: string;
  readonly sourcePath: string;
  readonly preview: string;
  readonly contentSha256: string;
  readonly alreadyImported: boolean;
  readonly requiresTrustApproval: boolean;
}

export interface ConfigImportPreviewSummary {
  readonly candidates: readonly ConfigImportCandidateItem[];
  readonly discoveryGranted: boolean;
}

export interface ConfigImportApplySummary {
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly importedIds: readonly string[];
  readonly warnings: readonly string[];
}

export interface ExternalSessionCandidateSummary {
  readonly id: string;
  readonly source: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly projectCwd: string;
  readonly messageCount: number;
  readonly preview: string;
  readonly updatedAtUnix: number;
  readonly alreadyImported: boolean;
}

export interface SessionImportPreviewResult {
  readonly candidates: readonly ExternalSessionCandidateSummary[];
  readonly discoveryGranted: boolean;
}

export interface SessionImportApplyResult {
  readonly importedCount: number;
  readonly skippedCount: number;
  readonly createdSessionIds: readonly string[];
  readonly warnings: readonly string[];
}

export type ImProviderName = "feishu" | "slack" | "dingtalk";

export type ImConnectionStateName = "connected" | "connecting" | "disabled" | "error";

export interface ImChannelSummary {
  readonly id: string;
  readonly provider: ImProviderName;
  readonly displayName: string;
  readonly appId: string;
  readonly defaultChatId?: string;
  readonly defaultProjectId?: string;
  readonly locale?: string;
  readonly enabled: boolean;
  readonly allowNonRedlineApproval: boolean;
  readonly hasCredentials: boolean;
  readonly connectionState: ImConnectionStateName;
  readonly lastError?: string;
  readonly updatedAt?: string;
}

export interface ImChannelUpsertInput {
  readonly id?: string;
  readonly provider: ImProviderName;
  readonly displayName: string;
  readonly appId: string;
  readonly defaultChatId?: string;
  readonly defaultProjectId?: string;
  readonly locale?: string;
  readonly enabled?: boolean;
  readonly allowNonRedlineApproval?: boolean;
  readonly credentialKeyRef?: string;
}

export interface UpdaterStatusSummary {
  readonly currentVersion: string;
  readonly latestVersion: string;
  readonly updateAvailable: boolean;
  readonly verifiedDualPqc: boolean;
  readonly stagedVersion?: string;
  readonly status: string;
  readonly detail?: string;
  readonly checkedAt?: string;
  readonly stageDir?: string;
}
