import {
  GrantScope as PbGrantScope,
  PathAccessMode as PbPathAccessMode,
  SandboxDriverKind as PbDriverKind,
  type GrantScopeName,
  type PathGrant,
  type ProfileFailoverOrder,
  type RateLimitHitNotice,
  type RateLimitHitSummary,
  type SandboxProfile,
  type SandboxProfileListResponse,
  type SandboxProfileSummary,
  type SandboxSettings,
  type SandboxState,
} from "@solir/protocol";

const DRIVER_KIND_MAP: Readonly<Record<number, SandboxState["driver"]>> = {
  [PbDriverKind.MICROVM_RESERVED]: "microvm_reserved",
  [PbDriverKind.OS_NATIVE]: "os_native",
};

const PATH_ACCESS_MAP: Readonly<Record<number, "read_only" | "read_write">> = {
  [PbPathAccessMode.READ_WRITE]: "read_write",
  [PbPathAccessMode.READ_ONLY]: "read_only",
};

const GRANT_SCOPE_MAP: Readonly<Record<number, GrantScopeName>> = {
  [PbGrantScope.ONCE]: "once",
  [PbGrantScope.PROJECT]: "project",
  [PbGrantScope.DENY]: "deny",
};

function mapSandboxGrantScope(scope: number): GrantScopeName {
  return GRANT_SCOPE_MAP[scope] ?? "deny";
}

export function mapSandboxProfile(p: SandboxProfile): SandboxProfileSummary {
  return {
    id: p.id,
    name: p.name,
    homePath: p.homePath,
    priority: p.priority,
    emailHint: p.emailHint || undefined,
    cooldownUntilUnix: Number(p.cooldownUntilUnix ?? 0n),
    cooldownReason: p.cooldownReason || undefined,
    authenticatedTools: { ...p.authenticatedTools },
  };
}

export function mapFailoverOrderByTool(
  raw: Readonly<Record<string, ProfileFailoverOrder>>
): Readonly<Record<string, readonly string[]>> {
  const out: Record<string, readonly string[]> = {};
  for (const [toolId, order] of Object.entries(raw)) {
    out[toolId] = [...order.profileIds];
  }
  return out;
}

export function mapSandboxSettings(pb: SandboxSettings): SandboxState {
  return {
    rootPath: pb.rootPath,
    isCustomRoot: pb.isCustomRoot,
    driver: DRIVER_KIND_MAP[pb.driver] ?? "os_native",
    activeProfileId: pb.activeProfileId || "default",
    profiles: pb.profiles.map(mapSandboxProfile),
    pathGrants: pb.pathGrants.map((g: PathGrant) => ({
      path: g.path,
      access: PATH_ACCESS_MAP[g.access] ?? "read_only",
      scope: mapSandboxGrantScope(g.scope),
      projectId: g.projectId || undefined,
    })),
    domainRules: pb.domainRules.map((d) => ({
      host: d.host,
      scope: mapSandboxGrantScope(d.scope),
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
    autoSwitchByTool: { ...pb.autoSwitchByTool },
    failoverOrderByTool: mapFailoverOrderByTool(pb.failoverOrderByTool),
    defaultCooldownSeconds: pb.defaultCooldownSeconds,
  };
}

export function mapSandboxProfileListPatch(
  prev: SandboxState | null,
  pb: SandboxProfileListResponse
): SandboxState | null {
  if (!prev) return null;
  return {
    ...prev,
    activeProfileId: pb.activeProfileId || prev.activeProfileId || "default",
    profiles: pb.profiles.map(mapSandboxProfile),
    autoSwitchByTool: { ...pb.autoSwitchByTool },
    failoverOrderByTool: mapFailoverOrderByTool(pb.failoverOrderByTool),
    defaultCooldownSeconds: pb.defaultCooldownSeconds,
  };
}

export function mapRateLimitHitNotice(pb: RateLimitHitNotice): RateLimitHitSummary {
  return {
    sessionId: pb.sessionId,
    toolId: pb.toolId,
    exhaustedProfileId: pb.exhaustedProfileId,
    exhaustedProfileName: pb.exhaustedProfileName,
    resetAtUnix: Number(pb.resetAtUnix ?? 0n),
    nextCandidateProfileId: pb.nextCandidateProfileId,
    nextCandidateProfileName: pb.nextCandidateProfileName,
    autoSwitchEnabled: Boolean(pb.autoSwitchEnabled),
    autoSwitched: Boolean(pb.autoSwitched),
    message: pb.message,
  };
}
