import {
  HookEventKind as PbHookEventKind,
  HookTrustStatus as PbHookTrustStatus,
  type AutomationRunHistoryResponse,
  type AutomationRunHistorySummary,
  type AutomationRunRecord,
  type AutomationRunRecordItem,
  type AutomationTriggerKindName,
  type ConfigImportApplyResponse,
  type ConfigImportApplySummary,
  type ConfigImportCandidate,
  type ConfigImportCandidateItem,
  type ConfigImportCategoryName,
  type ConfigImportPreviewResponse,
  type ConfigImportPreviewSummary,
  type ConfigImportSourceName,
  type HookEntry,
  type HookEntryItem,
  type HookEventName,
  type HooksTestResponse,
  type HookTestResultItem,
  type HookTrustStatusName,
  type ImChannelEntry,
  type ImChannelSummary,
  type ImConnectionStateName,
  type ImProviderName,
  type PluginActionResultSummary,
  type PluginEntry,
  type PluginEntryItem,
  type PluginPanelDescriptor,
  type PluginPanelItem,
  type PluginPanelSlotName,
  type PluginRunActionResponse,
  type UpdaterStatusResponse,
  type UpdaterStatusSummary,
} from "@solir/protocol";

const HOOK_EVENT_MAP: Readonly<Record<number, HookEventName>> = {
  [PbHookEventKind.PRE_MODEL_REQUEST]: "preModelRequest",
  [PbHookEventKind.POST_MODEL_REQUEST]: "postModelRequest",
  [PbHookEventKind.PRE_TOOL_USE]: "preToolUse",
  [PbHookEventKind.PERMISSION_REQUEST]: "permissionRequest",
  [PbHookEventKind.POST_TOOL_USE]: "postToolUse",
  [PbHookEventKind.PRE_COMPACT]: "preCompact",
  [PbHookEventKind.POST_COMPACT]: "postCompact",
  [PbHookEventKind.SESSION_START]: "sessionStart",
  [PbHookEventKind.SESSION_END]: "sessionEnd",
  [PbHookEventKind.USER_PROMPT_SUBMIT]: "userPromptSubmit",
  [PbHookEventKind.SUBAGENT_START]: "subagentStart",
  [PbHookEventKind.SUBAGENT_STOP]: "subagentStop",
  [PbHookEventKind.STOP]: "stop",
  [PbHookEventKind.INTERRUPT]: "interrupt",
};

const HOOK_TRUST_STATUS_MAP: Readonly<Record<number, HookTrustStatusName>> = {
  [PbHookTrustStatus.MANAGED]: "managed",
  [PbHookTrustStatus.UNTRUSTED]: "untrusted",
  [PbHookTrustStatus.TRUSTED]: "trusted",
  [PbHookTrustStatus.MODIFIED]: "modified",
};

const TRIGGER_KIND_MAP: Readonly<Record<string, AutomationTriggerKindName>> = {
  manual: "manual",
  cron: "cron",
  one_shot: "one_shot",
  git: "git",
  file: "file",
  im: "im",
};

const RUN_STATUS_MAP: Readonly<Record<string, AutomationRunRecordItem["status"]>> = {
  dispatched: "dispatched",
  skipped_precheck: "skipped_precheck",
  deferred_wake_settle: "deferred_wake_settle",
  deferred_concurrency: "deferred_concurrency",
  failed: "failed",
};

const PLUGIN_PANEL_SLOT_MAP: Readonly<Record<string, PluginPanelSlotName>> = {
  sidebar_tab: "sidebar_tab",
  workbench_tab: "workbench_tab",
  settings_card: "settings_card",
};

const IMPORT_SOURCE_MAP: Readonly<Record<string, ConfigImportSourceName>> = {
  claude: "claude",
  codex: "codex",
  antigravity: "antigravity",
  desktop: "desktop",
};

const IMPORT_CATEGORY_MAP: Readonly<Record<string, ConfigImportCategoryName>> = {
  agents_md: "agents_md",
  skill: "skill",
  mcp_server: "mcp_server",
  hook: "hook",
  memory: "memory",
};

const IM_PROVIDER_MAP: Readonly<Record<string, ImProviderName>> = {
  feishu: "feishu",
  slack: "slack",
  dingtalk: "dingtalk",
};

const IM_CONNECTION_STATE_MAP: Readonly<Record<string, ImConnectionStateName>> = {
  connected: "connected",
  connecting: "connecting",
  disabled: "disabled",
  error: "error",
};

export function mapHookEntry(pb: HookEntry): HookEntryItem {
  return {
    id: pb.id,
    name: pb.name,
    event: HOOK_EVENT_MAP[pb.event] ?? "preToolUse",
    command: pb.command,
    args: [...pb.args],
    matcher: pb.matcher || undefined,
    sourcePath: pb.sourcePath,
    contentSha256: pb.contentSha256,
    trustStatus: HOOK_TRUST_STATUS_MAP[pb.trustStatus] ?? "untrusted",
    enabled: pb.enabled,
    timeoutMs: pb.timeoutMs,
    projectId: pb.projectId || undefined,
  };
}

export function mapHookTestResult(pb: HooksTestResponse): HookTestResultItem {
  return {
    hookId: pb.hookId,
    executed: pb.executed,
    blockedUntrusted: pb.blockedUntrusted,
    exitCode: pb.exitCode,
    stdout: pb.stdout,
    stderr: pb.stderr,
    durationMs: Number(pb.durationMs),
  };
}

export function mapAutomationRunRecord(pb: AutomationRunRecord): AutomationRunRecordItem {
  return {
    runId: pb.runId,
    automationId: pb.automationId,
    sessionId: pb.sessionId || undefined,
    triggerKind: TRIGGER_KIND_MAP[pb.triggerKind] ?? "manual",
    status: RUN_STATUS_MAP[pb.status] ?? "failed",
    precheckExitCode: pb.precheckExitCode,
    precheckOutput: pb.precheckOutput || undefined,
    startedAt: pb.startedAt || new Date().toISOString(),
    finishedAt: pb.finishedAt || undefined,
  };
}

export function mapAutomationRunHistory(
  pb: AutomationRunHistoryResponse
): AutomationRunHistorySummary {
  return {
    runs: pb.runs.map(mapAutomationRunRecord),
    wakeSettleUntilUnixMs: Number(pb.wakeSettleUntilUnixMs),
    activeRuns: pb.activeRuns,
  };
}

function mapPluginPanel(pb: PluginPanelDescriptor): PluginPanelItem {
  return {
    id: pb.id,
    title: pb.title,
    slot: PLUGIN_PANEL_SLOT_MAP[pb.slot] ?? "settings_card",
    summary: pb.summary,
    a2uiSurfaceJson: pb.a2uiSurfaceJson || undefined,
    actions: [...pb.actions],
  };
}

export function mapPluginEntry(pb: PluginEntry): PluginEntryItem {
  return {
    id: pb.id,
    name: pb.name,
    version: pb.version,
    description: pb.description,
    author: pb.author,
    installed: pb.installed,
    enabled: pb.enabled,
    signatureVerified: pb.signatureVerified,
    signatureScheme: pb.signatureScheme,
    permissionFingerprint: pb.permissionFingerprint,
    capabilities: [...pb.capabilities],
    pendingUpdateVersion: pb.pendingUpdateVersion || undefined,
    pendingCapabilities: [...pb.pendingCapabilities],
    updateGrowsAccess: pb.updateGrowsAccess,
    workerEntrypoint: pb.workerEntrypoint || undefined,
    panels: pb.panels.map(mapPluginPanel),
    installedAt: pb.installedAt || undefined,
    sourceManifestSha256: pb.sourceManifestSha256 || undefined,
  };
}

export function mapPluginActionResult(pb: PluginRunActionResponse): PluginActionResultSummary {
  return {
    pluginId: pb.pluginId,
    panelId: pb.panelId,
    action: pb.action,
    exitCode: pb.exitCode,
    stdout: pb.stdout,
    stderr: pb.stderr,
    a2uiSurfaceJson: pb.a2uiSurfaceJson || undefined,
    durationMs: Number(pb.durationMs),
  };
}

function mapConfigImportCandidate(pb: ConfigImportCandidate): ConfigImportCandidateItem {
  return {
    id: pb.id,
    source: IMPORT_SOURCE_MAP[pb.source] ?? "claude",
    category: IMPORT_CATEGORY_MAP[pb.category] ?? "agents_md",
    name: pb.name,
    sourcePath: pb.sourcePath,
    preview: pb.preview,
    contentSha256: pb.contentSha256,
    alreadyImported: pb.alreadyImported,
    requiresTrustApproval: pb.requiresTrustApproval,
  };
}

export function mapConfigImportPreview(
  pb: ConfigImportPreviewResponse
): ConfigImportPreviewSummary {
  return {
    candidates: pb.candidates.map(mapConfigImportCandidate),
    discoveryGranted: pb.discoveryGranted,
  };
}

export function mapConfigImportApply(pb: ConfigImportApplyResponse): ConfigImportApplySummary {
  return {
    importedCount: pb.importedCount,
    skippedCount: pb.skippedCount,
    importedIds: [...pb.importedIds],
    warnings: [...pb.warnings],
  };
}

export function mapImChannel(pb: ImChannelEntry): ImChannelSummary {
  let fallbackState: ImConnectionStateName = "disabled";
  if (pb.enabled) fallbackState = "connecting";
  return {
    id: pb.id,
    provider: IM_PROVIDER_MAP[pb.provider] ?? "feishu",
    displayName: pb.displayName,
    appId: pb.appId,
    defaultChatId: pb.defaultChatId || undefined,
    defaultProjectId: pb.defaultProjectId || undefined,
    locale: pb.locale || undefined,
    enabled: pb.enabled,
    allowNonRedlineApproval: pb.allowNonRedlineApproval,
    hasCredentials: pb.hasCredentials,
    connectionState: IM_CONNECTION_STATE_MAP[pb.connectionState] ?? fallbackState,
    lastError: pb.lastError || undefined,
    updatedAt: pb.updatedAt || undefined,
  };
}

export * from "./sessionImportMappers";

export function mapUpdaterStatus(pb: UpdaterStatusResponse): UpdaterStatusSummary {
  return {
    currentVersion: pb.currentVersion,
    latestVersion: pb.latestVersion,
    updateAvailable: pb.updateAvailable,
    verifiedDualPqc: pb.verifiedDualPqc,
    stagedVersion: pb.stagedVersion || undefined,
    status: pb.status || "idle",
    detail: pb.detail || undefined,
    checkedAt: pb.checkedAt || undefined,
  };
}
