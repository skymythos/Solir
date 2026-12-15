export type GrantScopeName = "once" | "project" | "deny";
export type PathAccessName = "read_only" | "read_write";
export type ToolSourceName =
  | "none"
  | "sandbox"
  | "host"
  | "custom_path"
  | "desktop_app"
  | "desktop_bridge";

export interface ToolRuntimeCandidateSummary {
  readonly source: ToolSourceName;
  readonly originLabel: string;
  readonly binaryPath: string;
  readonly version: string;
  readonly capabilityTier: string;
  readonly runnable: boolean;
}

export interface SandboxProfileSummary {
  readonly id: string;
  readonly name: string;
  readonly homePath: string;
  readonly priority?: number;
  readonly emailHint?: string;
  readonly cooldownUntilUnix?: number;
  readonly cooldownReason?: string;
  readonly authenticatedTools?: Readonly<Record<string, boolean>>;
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
  readonly autoSwitchByTool?: Readonly<Record<string, boolean>>;
  readonly failoverOrderByTool?: Readonly<Record<string, readonly string[]>>;
  readonly defaultCooldownSeconds?: number;
}

export type SandboxSettingsSummary = SandboxState;

export interface RateLimitHitSummary {
  readonly sessionId: string;
  readonly toolId: string;
  readonly exhaustedProfileId: string;
  readonly exhaustedProfileName: string;
  readonly resetAtUnix: number;
  readonly nextCandidateProfileId: string;
  readonly nextCandidateProfileName: string;
  readonly autoSwitchEnabled: boolean;
  readonly autoSwitched: boolean;
  readonly message: string;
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
  readonly runtimeOrigin?: string;
  readonly capabilityTier?: string;
  readonly candidates?: readonly ToolRuntimeCandidateSummary[];
  readonly latestVersion?: string;
  readonly updateAvailable?: boolean;
  readonly releaseNotesUrl?: string;
  readonly checkedAtUnix?: number;
  readonly upgradeMethod?: string;
}

export interface HostAppEntrySummary {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly appPath: string;
  readonly installed: boolean;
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
