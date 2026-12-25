import type { ChatSend } from "../intents/values";
import type { ComposerQuote, StorageModule } from "@solir/native-spec";
import type {
  CollaborationModeName,
  GitStatusSummary,
  ExecutionEnvironmentName,
  UnifiedAnnotationItem,
} from "@solir/protocol";
export type BrowserBoundsRect = {
  readonly scale?: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export interface BrowserAnnotationItem {
  readonly id: string;
  readonly tabId: string;
  readonly url: string;
  readonly selector: string;
  readonly tagName: string;
  readonly textExcerpt: string;
  readonly rect: BrowserBoundsRect;
  readonly area?: BrowserBoundsRect;
  readonly editing?: boolean;
  readonly draft?: string;
  readonly basis?: import("./browserStyle").BrowserStyle;
  readonly style?: import("./browserStyle").BrowserStyle;
  readonly draftStyle?: import("./browserStyle").BrowserStyle;
  readonly adjusting?: boolean;
  readonly comment: string;
  readonly thumbnailDataUrl?: string;
  readonly createdAt: string;
}

export type WorkspaceLayoutMode = "chat" | "split" | "full";

export interface TurnFile {
  readonly tabId: string;
  readonly viewKey: string;
  readonly document: FileDocument;
}

export type TurnReference = {
  readonly sessionId: string;
  readonly id: string;
  readonly side?: "before" | "after";
  readonly commit?: true;
  readonly rootKey?: string;
  readonly line?: number;
};

export type WorkspaceTabDescriptor = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly targetId?: string;
  readonly turn?: TurnReference;
  readonly lastTurn?: boolean;
  readonly sideStatus?: "opening" | "failed";
  readonly initialUrl?: string;
  readonly customTitle?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly pinned?: boolean;
  readonly order: number;
  readonly isPreview?: boolean;
  readonly openerTabId?: string;
};

export interface PanelLayout {
  readonly summaryOpen?: boolean;
  readonly workspaceTabs: readonly WorkspaceTabDescriptor[];
  readonly activeWorkspaceTabId: string;
  readonly workspaceLayoutMode: WorkspaceLayoutMode;
}

export interface ShortcutUse {
  readonly id: string;
  readonly at: number;
}

export interface ShortcutPreferences {
  readonly pins: readonly string[] | null;
  readonly order: readonly string[];
  readonly clicks: readonly ShortcutUse[];
}

export interface ViewStorage {
  readonly windowId: string;
  readonly storage: StorageModule;
}

export interface FileDocument {
  readonly document?: import("@solir/protocol").OfficeDocument;
  readonly viewer?: import("./viewerTypes").ViewerState;
  readonly totalSize?: number;
  readonly missing?: boolean;
  readonly redacted?: boolean;
  readonly attribution?: import("./toolViews").AttributionRead;
  readonly path: string;
  readonly projectId: string;
  readonly requestId: string;
  readonly content: string | null;
  readonly revision: string | null;
  readonly mediaType: string | null;
  readonly rawBytes: Uint8Array | null;
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly loading: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly conflict: string | null;
  readonly highlightLine: number | null;
  readonly reveal?: import("./navigationTypes").CodePoint;
  readonly draft?: string;
}

export type FileClose = {
  readonly token: string;
  readonly file: FileDocument;
  readonly tabId: string;
  readonly note?: import("./toolViews").FileNote | null;
  readonly viewKey: string;
};

export type WorkspaceMode = "read" | "write" | "discuss" | "coordinate";

export interface ComposerReview {
  readonly id: string;
  readonly fromCli: string;
  readonly toCli: string;
  readonly handoff: string;
  readonly handoffRevision: string;
  readonly baseline: GitStatusSummary | null;
  readonly baselineRevision: string;
  readonly sourceDirectory?: string;
  readonly linkedSource?: boolean;
  readonly settings: string;
  readonly revision: string;
  readonly attachments: readonly string[];
  readonly draftNonce: number;
  readonly mode: WorkspaceMode;
  readonly role: string;
  readonly intent: ChatSend;
}

export type ImageMark = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
};

export interface PendingAttachment {
  readonly markup?: { readonly source: string; readonly marks: readonly ImageMark[] };
  readonly filename: string;
  readonly content: Uint8Array;
}

export type Prediction =
  | {
      readonly status: "waiting";
      readonly target: string;
      readonly runId: string;
      readonly sessionId: string;
      readonly epoch: number;
    }
  | {
      readonly status: "ready";
      readonly target: string;
      readonly text: string;
      readonly expiresAt: number;
    }
  | { readonly status: "dismissed"; readonly target: string; readonly runId: string };

export interface ComposerView {
  readonly composerMode: WorkspaceMode;
  readonly composerRoleId: string;
  readonly composerSending: boolean;
  readonly composerReview: ComposerReview | null;
  readonly pendingAttachments: ReadonlyMap<string, PendingAttachment>;
  readonly draftCreationKey: string;

  readonly activeSessionId: string;
  readonly selectedCli: string;
  readonly selectedModel: string;
  readonly selectedEffort: string;
  readonly collaborationMode: CollaborationModeName;
  readonly composerTargetEnv: ExecutionEnvironmentName;
  readonly composerTargetClusterId: string;
  readonly composerTargetSshHostId: string;
  readonly composerReferences: readonly import("./composerReferences").ComposerReference[];
  readonly prediction: Prediction | undefined;
  readonly composerDraft: string;
  readonly sideChatDraft: string;
  readonly composerDraftNonce: number;
  readonly composerQuote: ComposerQuote | null;
  readonly composerQuoteNonce: number;
  readonly composerAttachments: readonly string[];
  readonly composerPreviews: ReadonlyMap<string, string>;
  readonly composerMountedSkills: readonly string[];
  readonly composerMountedMcps: readonly string[];
}

export interface SessionView extends PanelLayout, ComposerView {
  readonly goalBusy?: boolean;
  readonly ideEnabled?: boolean;
  readonly notes?: import("./chatNotes").NotesView;
  readonly goalSheet?: {
    readonly mode: "edit" | "clear" | "resume" | "set" | "replace";
    readonly version: number;
    readonly objective: string;
    readonly budgetTokens: number;
    readonly draftNonce: number;
    readonly failed?: boolean;
  };
  readonly pullRequest?: import("./pullRequest").PullRequestView;
  readonly reviewNotesByProjectId: Readonly<
    Record<string, readonly import("@solir/protocol").InlineDiffReviewNote[]>
  >;
  readonly reviewDelivery?: string;
  readonly reviewDraft?: {
    readonly target: import("./toolViews").ReviewAnchor;
    readonly comment: string;
  };
  readonly browserAnnotationMode: boolean;
  readonly browserAnnotationExit?: boolean;
  readonly browserAnnotations: readonly BrowserAnnotationItem[];
  readonly annotationDelivery?: string;
  readonly unifiedAnnotations: readonly UnifiedAnnotationItem[];
  readonly toolViews: ReadonlyMap<string, import("./toolViews").ToolOptions>;
  readonly documents: ReadonlyMap<string, FileDocument>;
  readonly fullComposerCollapsed: boolean;
  readonly closedTabUndoStack: readonly WorkspaceTabDescriptor[];
}
