import {
  GrantScope as PbGrantScope,
  InstallMethodKind as PbInstallMethodKind,
  PathAccessMode as PbPathAccessMode,
  PbApprovalStatus,
  PbStreamBlockKind as PbBlockKind,
  PbStreamBlockRole as PbBlockRole,
  PermissionMode as PbPermissionMode,
  RiskLevel as PbRiskLevel,
  SandboxDriverKind as PbDriverKind,
  ToolSource as PbToolSource,
  type ApprovalRecord,
  type GrantScopeName,
  type PathGrant,
  type PbStreamBlock,
  type PermissionModeName,
  type Project,
  type RiskLevelName,
  type SandboxSettings,
  type SandboxState,
  type Session,
  type SessionSummary,
  type StreamBlock,
  type StreamBlockKind,
  type StreamBlockRole,
  type ToolEntry,
  type ToolEntrySummary,
  type ToolInstallOption,
  type WorkspaceProject,
} from "@solir/protocol";
import { mintServerApprovedStamp, type AuthoritativeApprovalRecord } from "../state/store";

const BLOCK_KIND_MAP: Readonly<Record<number, StreamBlockKind>> = {
  [PbBlockKind.TEXT]: "text",
  [PbBlockKind.THINKING]: "thinking",
  [PbBlockKind.TOOL_CALL]: "tool_call",
  [PbBlockKind.DIFF]: "diff",
  [PbBlockKind.APPROVAL]: "approval",
  [PbBlockKind.ARTIFACT]: "artifact",
  [PbBlockKind.NOTICE]: "notice",
  [PbBlockKind.A2UI]: "a2ui",
};

const BLOCK_ROLE_MAP: Readonly<Record<number, StreamBlockRole>> = {
  [PbBlockRole.USER]: "user",
  [PbBlockRole.ASSISTANT]: "assistant",
  [PbBlockRole.SYSTEM]: "system",
};

const PERMISSION_MODE_MAP: Readonly<Record<number, PermissionModeName>> = {
  [PbPermissionMode.STRICT]: "strict",
  [PbPermissionMode.STANDARD]: "standard",
  [PbPermissionMode.AUTO]: "auto",
};

const TOOL_SOURCE_MAP: Readonly<Record<number, ToolEntrySummary["source"]>> = {
  [PbToolSource.NONE]: "none",
  [PbToolSource.SANDBOX]: "sandbox",
  [PbToolSource.HOST]: "host",
  [PbToolSource.CUSTOM_PATH]: "custom_path",
};

const INSTALL_KIND_MAP: Readonly<Record<number, ToolInstallOption["kind"]>> = {
  [PbInstallMethodKind.OFFICIAL_BINARY]: "official_binary",
  [PbInstallMethodKind.MISE]: "mise",
  [PbInstallMethodKind.HOMEBREW]: "homebrew",
  [PbInstallMethodKind.NPM]: "npm",
  [PbInstallMethodKind.CARGO]: "cargo",
};

const RISK_LEVEL_MAP: Readonly<Record<number, RiskLevelName>> = {
  [PbRiskLevel.CRITICAL]: "critical",
  [PbRiskLevel.HIGH]: "high",
};

const GRANT_SCOPE_TO_PB: Readonly<Record<GrantScopeName, PbGrantScope>> = {
  once: PbGrantScope.ONCE,
  project: PbGrantScope.PROJECT,
  deny: PbGrantScope.DENY,
};

export function mapRiskLevel(level: number): RiskLevelName {
  return RISK_LEVEL_MAP[level] ?? "high";
}

export function toPbGrantScope(scope: GrantScopeName): PbGrantScope {
  return GRANT_SCOPE_TO_PB[scope];
}

const DRIVER_KIND_MAP: Readonly<Record<number, SandboxState["driver"]>> = {
  [PbDriverKind.MICROVM_RESERVED]: "microvm_reserved",
  [PbDriverKind.OS_NATIVE]: "os_native",
};

const PATH_ACCESS_MAP: Readonly<Record<number, "read_only" | "read_write">> = {
  [PbPathAccessMode.READ_WRITE]: "read_write",
  [PbPathAccessMode.READ_ONLY]: "read_only",
};

export function mapPermissionMode(mode: number): PermissionModeName {
  return PERMISSION_MODE_MAP[mode] ?? "standard";
}

export function mapGrantScope(scope: number): "once" | "project" | "deny" {
  if (scope === PbGrantScope.ONCE) return "once";
  if (scope === PbGrantScope.PROJECT) return "project";
  return "deny";
}

export function mapApprovalStatus(status: number): "pending" | "approved" | "rejected" {
  if (status === PbApprovalStatus.APPROVED) return "approved";
  if (status === PbApprovalStatus.REJECTED) return "rejected";
  return "pending";
}

function optMetaStr(v: string): string | undefined {
  if (v) return v;
  return undefined;
}

function mapOptionalBlockMeta(meta: PbStreamBlock["meta"]): StreamBlock["meta"] | undefined {
  if (!meta) return undefined;
  return {
    command: optMetaStr(meta.command),
    durationMs: Number(meta.durationMs) || undefined,
    filePath: optMetaStr(meta.filePath),
    added: meta.added || undefined,
    deleted: meta.deleted || undefined,
    approvalId: optMetaStr(meta.approvalId),
    impactScope: optMetaStr(meta.impactScope),
    channel: optMetaStr(meta.channel),
    status: mapApprovalStatus(meta.status),
    attachmentUri: optMetaStr(meta.attachmentUri),
    isError: meta.isError || undefined,
    model: optMetaStr(meta.model),
    surfaceId: optMetaStr(meta.surfaceId),
    catalogId: optMetaStr(meta.catalogId),
    protocolVersion: optMetaStr(meta.protocolVersion),
  };
}

export function mapStreamBlock(pb: PbStreamBlock): StreamBlock {
  return {
    id: pb.id,
    sessionId: pb.sessionId,
    role: BLOCK_ROLE_MAP[pb.role] ?? "assistant",
    kind: BLOCK_KIND_MAP[pb.kind] ?? "text",
    title: pb.title || undefined,
    content: pb.content,
    cli: pb.toolId || undefined,
    streaming: pb.streaming,
    collapsed: pb.collapsed,
    meta: mapOptionalBlockMeta(pb.meta),
    createdAt: pb.createdAt || new Date().toISOString(),
  };
}

function mapSessionWorktreeFields(pb: Session) {
  return {
    projectId: pb.projectId || undefined,
    worktreePath: pb.worktreePath || undefined,
    branch: pb.branch || undefined,
    baseCommit: pb.baseCommit || undefined,
    worktreeMode: pb.worktreeMode || undefined,
  };
}

export function mapSession(pb: Session): SessionSummary {
  return {
    id: pb.id,
    title: pb.title,
    ...mapSessionWorktreeFields(pb),
    agentProfileId: pb.agentProfileId || undefined,
    sandboxProfileId: pb.sandboxProfileId || undefined,
    parentSessionId: pb.parentSessionId || undefined,
    cli: pb.toolId || "claude",
    model: pb.model || undefined,
    effort: pb.effort || undefined,
    permissionMode: mapPermissionMode(pb.permissionMode),
    epoch: Number(pb.epoch),
    lastSeq: Number(pb.lastSeq),
    eventCount: pb.eventCount,
    pendingApproval: pb.pendingApproval,
    updatedAt: pb.updatedAt || new Date().toISOString(),
    archived: pb.archived,
  };
}

function resolveProjectDirs(pb: Project): readonly string[] {
  if (pb.dirs.length > 0) return [...pb.dirs];
  if (pb.dir) return [pb.dir];
  return [];
}

export function mapProject(pb: Project): WorkspaceProject {
  const dirs = resolveProjectDirs(pb);
  return {
    id: pb.id,
    name: pb.name,
    dir: pb.dir || dirs[0] || "",
    dirs,
    branch: pb.branch,
    coordinatorCli: pb.coordinatorTool || "claude",
    isGitRepo: pb.isGitRepo,
    archived: pb.archived,
    mainSessionId: pb.mainSessionId || undefined,
  };
}

function mintOptionalStamp(hex: string): AuthoritativeApprovalRecord["serverSignature"] {
  if (!hex) return undefined;
  return mintServerApprovedStamp(hex);
}

export function mapApprovalRecord(pb: ApprovalRecord): AuthoritativeApprovalRecord {
  return {
    id: pb.approvalId,
    taskId: pb.runId || pb.approvalId,
    sessionId: pb.sessionId,
    projectId: pb.projectId || undefined,
    riskLevel: mapRiskLevel(pb.riskLevel),
    title: pb.title,
    action: pb.action,
    impactScope: pb.impactScope,
    channel: pb.channel,
    status: mapApprovalStatus(pb.status),
    grantScope: mapGrantScope(pb.grantScope),
    createdAt: pb.createdAt || new Date().toISOString(),
    serverSignature: mintOptionalStamp(pb.serverStampHex),
  };
}

export function mapSandboxSettings(pb: SandboxSettings): SandboxState {
  return {
    rootPath: pb.rootPath,
    isCustomRoot: pb.isCustomRoot,
    driver: DRIVER_KIND_MAP[pb.driver] ?? "os_native",
    activeProfileId: pb.activeProfileId || "default",
    profiles: pb.profiles.map((p) => ({ id: p.id, name: p.name, homePath: p.homePath })),
    pathGrants: pb.pathGrants.map((g: PathGrant) => ({
      path: g.path,
      access: PATH_ACCESS_MAP[g.access] ?? "read_only",
      scope: mapGrantScope(g.scope),
      projectId: g.projectId || undefined,
    })),
    domainRules: pb.domainRules.map((d) => ({
      host: d.host,
      scope: mapGrantScope(d.scope),
      projectId: d.projectId || undefined,
    })),
    defaultDomains: [...pb.defaultDomains],
    protectedPaths: [...pb.protectedPaths],
    discovery: {
      allowPathScan: Boolean(pb.discovery?.allowPathScan),
      allowAuthCheck: Boolean(pb.discovery?.allowAuthCheck),
      grantedAtUnix: Number(pb.discovery?.grantedAtUnix ?? 0n),
    },
    computerUse: {
      enabled: Boolean(pb.computerUse?.enabled),
      updatedAtUnix: Number(pb.computerUse?.updatedAtUnix ?? 0n),
      permissionMode: "standard",
    },
    sandboxAutoAllow: pb.sandboxAutoAllow,
  };
}

export function mapToolEntry(pb: ToolEntry): ToolEntrySummary {
  return {
    id: pb.id,
    name: pb.name,
    installed: pb.installed,
    source: TOOL_SOURCE_MAP[pb.source] ?? "none",
    binaryPath: pb.binaryPath,
    customPath: pb.customPath,
    version: pb.version,
    authenticated: pb.authenticated,
    loginHint: pb.loginHint,
    installMethods: pb.installMethods.map((m) => ({
      kind: INSTALL_KIND_MAP[m.kind] ?? "official_binary",
      label: m.label,
      command: m.command,
      available: m.available,
    })),
  };
}
