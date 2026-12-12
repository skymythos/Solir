import type {
  AgentProfile,
  Automation,
  AutomationSummary,
  CLIRuntimeInfo,
  DiffFileSchema,
  DiffFileSummary,
  EmployeeSummary,
  MaasCliRouting,
  MaasConnectorType,
  MaasProviderSummary,
  MaasStateSnapshot,
  MCPServerInfo,
  MessageShape,
  PbCliRuntimeInfo,
  PbMaasProvider,
  PbMaasState,
  PbMcpServerInfo,
  PbSessionThread,
  PbSkillInfo,
  PbWorkspaceTab,
  PbWorktreeInfo,
  SessionThreadSummary,
  SkillInfo,
  WorkspaceTabDescriptor,
  WorktreeSummary,
} from "@solir/protocol";

function mapConnectorType(raw: string): MaasConnectorType {
  if (raw === "apigo" || raw === "skymythos" || raw === "generic") return raw;
  return "generic";
}

function mapGatewayKind(raw: string): "auto" | "apigo" | "generic" {
  if (raw === "apigo" || raw === "generic" || raw === "auto") return raw;
  return "auto";
}

function mapRoutingMode(raw: string): "native" | "maas" {
  if (raw === "maas") return "maas";
  return "native";
}

export function mapCliRuntime(pb: PbCliRuntimeInfo): CLIRuntimeInfo {
  const modelEffortLevels: Record<string, readonly string[]> = {};
  for (const [k, v] of Object.entries(pb.modelEffortLevels)) {
    modelEffortLevels[k] = [...v.levels];
  }
  const modelContextWindows: Record<string, number> = {};
  for (const [k, v] of Object.entries(pb.modelContextWindows)) {
    modelContextWindows[k] = Number(v);
  }
  return {
    id: pb.id,
    name: pb.name,
    cmd: pb.cmd,
    path: pb.path,
    ver: pb.ver,
    auth: pb.auth,
    roleHint: pb.roleHint,
    defaultModel: pb.defaultModel,
    models: [...pb.models],
    defaultEffort: pb.defaultEffort,
    effortLevels: [...pb.effortLevels],
    modelEffortLevels,
    defaultContextWindow: Number(pb.defaultContextWindow) || undefined,
    modelContextWindows,
    mode: pb.mode || "native",
    providerId: pb.providerId || undefined,
    providerName: pb.providerName || undefined,
    supportsMaas: pb.supportsMaas,
    enabled: pb.enabled,
    ping: pb.ping,
    found: pb.found,
  };
}

export function mapSkill(pb: PbSkillInfo): SkillInfo {
  return {
    id: pb.id,
    name: pb.name,
    short: pb.shortCode,
    dirs: [...pb.dirs],
    source: pb.source,
    installed: pb.installed,
    enabled: pb.enabled,
    cliSync: [...pb.cliSync],
    trigger: pb.trigger,
    rules: [...pb.rules],
    boundEmployees: [...pb.boundEmployees],
    desc: pb.desc,
  };
}

function optionalStringArray(list: readonly string[]): readonly string[] | undefined {
  if (list.length > 0) return [...list];
  return undefined;
}

export function mapMcpServer(pb: PbMcpServerInfo): MCPServerInfo {
  return {
    id: pb.id,
    name: pb.name,
    sourceType: pb.sourceType,
    command: pb.command || undefined,
    args: optionalStringArray(pb.args),
    url: pb.url || undefined,
    enabled: pb.enabled,
    source: pb.source,
  };
}

function optionalString(v: string): string | undefined {
  if (v) return v;
  return undefined;
}

export function mapSessionThread(pb: PbSessionThread): SessionThreadSummary {
  return {
    id: pb.id,
    title: pb.title,
    cli: pb.cli,
    model: optionalString(pb.model),
    effort: optionalString(pb.effort),
    employeeName: optionalString(pb.employeeName),
    worktreePath: optionalString(pb.worktreePath),
    worktreeMode: optionalString(pb.worktreeMode),
    branch: pb.branch,
    status: pb.status,
    reviewState: optionalString(pb.reviewState),
    diffSummary: optionalString(pb.diffSummary),
    diffFileCount: pb.diffFileCount,
    added: pb.added,
    deleted: pb.deleted,
    prompt: optionalString(pb.prompt),
    output: optionalString(pb.output),
    error: optionalString(pb.error),
    exitCode: pb.exitCode,
    updatedAt: pb.updatedAt,
  };
}

function normalizeRootUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/v1")) return trimmed.slice(0, -3);
  return trimmed;
}

function mapMaasProvider(pb: PbMaasProvider): MaasProviderSummary {
  const cliAssignments: Record<string, readonly string[]> = {};
  for (const [k, v] of Object.entries(pb.cliAssignments)) {
    cliAssignments[k] = [...v.levels];
  }
  return {
    id: pb.id,
    name: pb.name,
    baseUrl: pb.baseUrl,
    rootUrl: normalizeRootUrl(pb.baseUrl),
    apiKeyPreview: pb.apiKeyPreview,
    maskedApiKey: pb.apiKeyPreview,
    hasApiKey: pb.hasApiKey,
    connectorType: mapConnectorType(pb.connectorType),
    gatewayKind: mapGatewayKind(pb.gatewayKind),
    enabled: pb.enabled,
    models: pb.models.map((m) => ({
      id: m.id,
      name: m.name,
      family: m.family,
      contextWindow: Number(m.contextWindow),
      protocols: [...m.protocols],
    })),
    cliAssignments,
    modelProtocols: { ...pb.modelProtocols },
    lastSyncedAt: pb.lastSyncedAt,
    lastError: pb.lastError,
    lastSyncError: pb.lastError,
  };
}

export function mapMaasState(pb?: PbMaasState): MaasStateSnapshot {
  if (!pb) return { providers: [], cliRouting: {} };
  const cliRouting: Record<string, MaasCliRouting> = {};
  for (const [k, v] of Object.entries(pb.cliRouting)) {
    cliRouting[k] = {
      cli: v.cli,
      mode: mapRoutingMode(v.mode),
      providerId: v.providerId,
      providerName: v.providerName,
      defaultModel: v.defaultModel,
    };
  }
  return {
    providers: pb.providers.map(mapMaasProvider),
    cliRouting,
  };
}

export function mapDiffFile(pb: MessageShape<typeof DiffFileSchema>): DiffFileSummary {
  return {
    path: pb.path,
    added: pb.added,
    deleted: pb.deleted,
    patch: pb.patch,
  };
}

export function mapWorkspaceTab(pb: PbWorkspaceTab): WorkspaceTabDescriptor {
  return {
    id: pb.id,
    kind: pb.kind,
    title: pb.title,
    targetId: pb.targetId || undefined,
    projectId: pb.projectId || undefined,
    sessionId: pb.sessionId || undefined,
    pinned: pb.pinned,
    order: pb.order,
    isPreview: pb.isPreview,
    openerTabId: pb.openerTabId || undefined,
  };
}

export function mapWorktreeInfo(pb: PbWorktreeInfo): WorktreeSummary {
  return {
    id: pb.id,
    projectId: pb.projectId,
    path: pb.path,
    branch: pb.branch,
    headSha: pb.headSha,
    isMain: pb.isMain,
    dirty: pb.dirty,
  };
}

export function mapAgentProfile(pb: AgentProfile): EmployeeSummary {
  return {
    id: pb.id,
    name: pb.name,
    role: pb.role,
    description: pb.description,
    defaultModelId: pb.defaultToolId || "claude",
    systemPrompt: pb.systemPrompt || undefined,
    completedCount: pb.completedCount,
  };
}

export function mapAutomation(pb: Automation): AutomationSummary {
  return {
    id: pb.id,
    name: pb.name,
    projectId: pb.projectId || undefined,
    toolId: pb.toolId || "claude",
    prompt: pb.prompt,
    schedule: pb.schedule || "manual",
    enabled: pb.enabled,
    lastRunAt: pb.lastRunAt || undefined,
    triggerKind: pb.triggerKind || undefined,
    precheckCmd: pb.precheckCmd || undefined,
    maxConcurrency: pb.maxConcurrency || undefined,
    wakeSettleSec: pb.wakeSettleSec || undefined,
    triggerFilter: pb.triggerFilter || undefined,
  };
}
