// Stave Native Component Registry & Bidirectional Bridge Protocol (@solir/native-spec)
// Enables progressive per-platform nativization without duplicating business logic:
// - Region components ("solir.sidebar", "solir.toolbar", "solir.inspector", "solir.security-modal")
//   are natively mounted by SwiftUI on macOS/iOS (or Compose on Android), while the shared
//   WKWebView detail canvas automatically hides web fallbacks.
// - Inline components ("solir.composer", "solir.terminal") support Stave same-layer slot mounting
//   with live layout rect + props synchronization, falling back cleanly to React 19 on Web/Win/Linux.

export const NATIVE_COMPONENT_IDS = [
  "solir.sidebar",
  "solir.toolbar",
  "solir.inspector",
  "solir.security-modal",
  "solir.composer",
  "solir.terminal",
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
  readonly composerDraftSeed?: string;
  readonly composerDraftNonce?: number;
  readonly composerQuote?: ComposerQuote | null;
  readonly composerAttachments?: readonly string[];
  readonly composerMountedSkills?: readonly string[];
  readonly composerMountedMcps?: readonly string[];
  readonly themePreference: string;
  readonly locale?: string;
  readonly runtimeMode: string;
  readonly sidebarOpenDesktop: boolean;
  readonly workbenchOpen: boolean;
  readonly workbenchTab: string;
  readonly sideChatOpen: boolean;
  readonly activeApprovalModalId: string | null;
  readonly hasWebModalOpen: boolean;
  readonly isStreaming: boolean;
  readonly adeMode?: "chat" | "code";
  readonly activeDestination?: string;
  readonly pinnedDestinations?: readonly string[];
  readonly reviewRailOpen?: boolean;
  readonly workspaceLayoutMode?: "chat" | "split" | "full";
  readonly workspaceTabs?: ReadonlyArray<{
    readonly id: string;
    readonly kind: string;
    readonly title: string;
    readonly targetId?: string;
    readonly projectId?: string;
    readonly sessionId?: string;
    readonly pinned?: boolean;
    readonly isPreview?: boolean;
  }>;
  readonly activeWorkspaceTabId?: string;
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
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly name: string;
    readonly kind: string;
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
  readonly sideChatMessages?: ReadonlyArray<{
    readonly id: string;
    readonly role: string;
    readonly content: string;
    readonly streaming?: boolean;
  }>;
  readonly sessionThreads?: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly cli: string;
    readonly employeeName?: string;
    readonly branch: string;
    readonly status: string;
    readonly diffSummary?: string;
    readonly diffFileCount: number;
    readonly added: number;
    readonly deleted: number;
    readonly output?: string;
    readonly prompt?: string;
    readonly error?: string;
    readonly updatedAt: string;
  }>;
  readonly sessionMcpUsage?: ReadonlyArray<{
    readonly server: string;
    readonly callCount: number;
    readonly tools: readonly string[];
    readonly hasError: boolean;
    readonly active: boolean;
    readonly mounted: boolean;
  }>;
  readonly browserAnnotationMode?: boolean;
  readonly browserAnnotations?: ReadonlyArray<{
    readonly id: string;
    readonly url: string;
    readonly selector: string;
    readonly tagName: string;
    readonly textExcerpt: string;
    readonly comment: string;
  }>;
  readonly p2p: {
    readonly transport: string;
    readonly pqcHandshake: string;
    readonly centralizedCloud: boolean;
  };
}

export interface NativeI18nHostMeta {
  readonly locale: string;
  readonly prefSeq?: number;
  readonly otaEpoch?: number;
  readonly bundledSeq?: number;
  readonly bundledKeyCount?: number;
  readonly bundledSchemaHash?: string;
  readonly revision: string;
}

export interface NativeI18nSyncPacket {
  readonly op: "i18n.sync";
  readonly locale: string;
  readonly preference: string;
  readonly prefSeq: number;
  readonly otaEpoch: number;
  readonly manifestSeq: number;
  readonly schemaPrefixHash: string;
  readonly revision: string;
  readonly strings?: readonly string[];
}

export interface NativeComponentRegistry {
  readonly registeredIds: ReadonlySet<NativeComponentId>;
  has(id: NativeComponentId): boolean;
  mountInline(
    slotId: string,
    componentId: NativeComponentId,
    rect: NativeComponentSlotRect,
    props?: Record<string, unknown>
  ): void;
  updateInline(
    slotId: string,
    rect: NativeComponentSlotRect,
    props?: Record<string, unknown>
  ): void;
  unmountInline(slotId: string): void;
  syncHostProjection(projection: HostShellProjection): void;
  syncNativeI18n?(packet: NativeI18nSyncPacket): void;
}

export function createEmptyNativeComponentRegistry(): NativeComponentRegistry {
  const empty = new Set<NativeComponentId>();
  return {
    registeredIds: empty,
    has: () => false,
    mountInline: () => {},
    updateInline: () => {},
    unmountInline: () => {},
    syncHostProjection: () => {},
    syncNativeI18n: () => {},
  };
}
