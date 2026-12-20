export const NATIVE_COMPONENT_IDS = [
  "solir.sidebar",
  "solir.toolbar",
  "solir.browser",
  "solir.security-modal",
  "solir.composer",
] as const;

export type NativeComponentId = (typeof NATIVE_COMPONENT_IDS)[number];

export interface NativeComponentSlotRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ComposerQuote {
  readonly blockId: string;
  readonly role: "user" | "assistant";
  readonly sourceLabel: string;
  readonly text: string;
  readonly nonce: number;
}

export interface HostShellProjection {
  readonly activeTab: string;
  readonly activeSessionId: string;
  readonly activeProjectId?: string | null;
  readonly selectedCli: string;
  readonly cliLocked?: boolean;
  readonly selectedModel?: string;
  readonly selectedEffort?: string;
  readonly contextUsage?: {
    readonly cli: string;
    readonly model: string;
    readonly inputTokens: number;
    readonly cachedTokens: number;
    readonly outputTokens: number;
    readonly usedTokens: number;
    readonly contextWindow: number;
    readonly source: "reported" | "estimated";
  };
  readonly sessionViewKey?: string;
  readonly composerDraftSeed?: string;
  readonly composerDraftNonce?: number;
  readonly composerQuote?: ComposerQuote | null;
  readonly composerAttachments?: readonly string[];
  readonly composerMountedSkills?: readonly string[];
  readonly composerMountedMcps?: readonly string[];
  readonly themePreference: string;
  readonly locale?: string;
  readonly runtimeMode: string;
  readonly workbenchOpen: boolean;
  readonly activeApprovalModalId: string | null;
  readonly hasWebModalOpen: boolean;
  readonly isStreaming: boolean;
  readonly reviewRailOpen?: boolean;
  readonly workspaceLayoutMode?: "chat" | "split" | "full";
  readonly workspaceTabs: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly targetId?: string;
    readonly initialUrl?: string;
  }>;
  readonly activeWorkspaceTabId: string;
  readonly worktrees?: Readonly<
    Record<
      string,
      ReadonlyArray<{
        readonly id: string;
        readonly projectId: string;
        readonly path: string;
        readonly branch: string;
        readonly headSha: string;
        readonly isMain: boolean;
        readonly dirty: boolean;
      }>
    >
  >;
  readonly activeWorktreePathByProjectId?: Readonly<Record<string, string>>;
  readonly unreadSessionIds?: readonly string[];
  readonly sessions: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly cli: string;
    readonly projectId?: string;
    readonly updatedAt?: string;
    readonly pendingApproval: boolean;
    readonly parentSessionId?: string;
    readonly worktreePath?: string;
    readonly branch?: string;
    readonly worktreeMode?: string;
    readonly running?: boolean;
  }>;
  readonly projects: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly dir: string;
    readonly dirs?: readonly string[];
    readonly branch: string;
    readonly mainSessionId?: string;
    readonly isGitRepo?: boolean;
  }>;
  readonly approvals: ReadonlyArray<{
    readonly id: string;
    readonly taskId: string;
    readonly sessionId?: string;
    readonly title: string;
    readonly action: string;
    readonly impactScope: string;
    readonly channel: string;
    readonly riskLevel?: string;
    readonly status: string;
  }>;
  readonly diffs: ReadonlyArray<{
    readonly path: string;
    readonly added: number;
    readonly deleted: number;
  }>;
  readonly clis?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly found: boolean;
    readonly defaultModel: string;
    readonly models: readonly string[];
    readonly defaultEffort: string;
    readonly effortLevels: readonly string[];
    readonly modelEffortLevels: Readonly<Record<string, readonly string[]>>;
  }>;
  readonly skills?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly desc: string;
    readonly source: string;
    readonly enabled: boolean;
  }>;
  readonly mcpServers?: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly sourceType: string;
    readonly command?: string;
    readonly url?: string;
    readonly enabled: boolean;
    readonly source?: string;
  }>;
  readonly sessionThreads: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly cli: string;
    readonly employeeName?: string;
    readonly status: string;
    readonly added: number;
    readonly deleted: number;
  }>;
  readonly sessionMcpCount: number;
  readonly sessionMcpError: boolean;
}

export interface NativeComponentRegistry {
  readonly registeredIds: ReadonlySet<NativeComponentId>;
  setSlot(id: NativeComponentId, rect: NativeComponentSlotRect | null): void;
}
