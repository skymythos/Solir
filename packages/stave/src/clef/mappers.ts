import {
  GrantScope as PbGrantScope,
  PathAccessMode as PbPathAccessMode,
  PbApprovalStatus,
  PbStreamBlockKind as PbBlockKind,
  PbStreamBlockRole as PbBlockRole,
  PermissionMode as PbPermissionMode,
  RiskLevel as PbRiskLevel,
  SandboxDriverKind as PbDriverKind,
  type ApprovalRecord,
  type ContextUsage,
  type GrantScopeName,
  type PathGrant,
  type PbSessionSearchHit,
  type PbStreamBlock,
  type PermissionModeName,
  type RiskLevelName,
  type SandboxSettings,
  type SandboxState,
  type Session,
  type SessionContextUsage,
  type SessionSearchHitSummary,
  type SessionSummary,
  type StreamBlock,
  type StreamBlockKind,
  type StreamBlockRole,
} from "@solir/protocol";
import { mintServerApprovedStamp, type AuthoritativeApprovalRecord } from "../state/store";
import { mapProject, mapSessionRemoteFields } from "./connectorMappers";
import { mapToolEntry } from "./toolMappers";

export { mapProject, mapToolEntry };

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
  let exitCode: number | undefined;
  if (meta.hasExitCode) {
    exitCode = meta.exitCode;
  }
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
    turnId: optMetaStr(meta.turnId),
    phase: optMetaStr(meta.phase),
    toolKind: optMetaStr(meta.toolKind),
    exitCode,
    hasExitCode: meta.hasExitCode || undefined,
    cwd: optMetaStr(meta.cwd),
    toolStatus: optMetaStr(meta.toolStatus),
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
    ...mapSessionRemoteFields(pb),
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
    pinned: Boolean(pb.pinned),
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

function normalizeCostUsd(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw;
}

export function mapContextUsage(
  usage: ContextUsage,
  fallbackCli: string,
  fallbackModel: string
): SessionContextUsage {
  return {
    cli: usage.cli || fallbackCli,
    model: usage.model || fallbackModel,
    inputTokens: Math.max(0, Number(usage.inputTokens)),
    cachedTokens: Math.max(0, Number(usage.cachedTokens)),
    cacheWriteTokens: Math.max(0, Number(usage.cacheWriteTokens)),
    outputTokens: Math.max(0, Number(usage.outputTokens)),
    usedTokens: Math.max(0, Number(usage.totalTokens)),
    contextWindow: Math.max(0, Number(usage.contextWindow)),
    costUsd: normalizeCostUsd(usage.costUsd),
    source: "reported",
  };
}

export function mapSessionSearchHit(pb: PbSessionSearchHit): SessionSearchHitSummary {
  return {
    sessionId: pb.sessionId,
    title: pb.title,
    cli: pb.cli,
    snippet: pb.snippet,
    updatedAtUnix: Number(pb.updatedAtUnix),
  };
}
