import type { DocumentCollection, FileDocument } from "../types/fileDocument";
import type { BrowserBoundsRect } from "../types/browser";
import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "../types/workspace";
import type { ProjectThreadView, ThreadResolutions } from "../types/threadPanel";
import type { PendingAttachment } from "../types/composer";
import type { ChatSend } from "../types/values";
import type { ComposerQuote, StorageModule } from "@solir/native-spec";
import type {
  CollaborationModeName,
  GitStatusSummary,
  ExecutionEnvironmentName,
  UnifiedAnnotationItem,
} from "@solir/protocol";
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
  readonly basis?: import("../types/browserStyle").BrowserStyle;
  readonly style?: import("../types/browserStyle").BrowserStyle;
  readonly draftStyle?: import("../types/browserStyle").BrowserStyle;
  readonly adjusting?: boolean;
  readonly comment: string;
  readonly thumbnailDataUrl?: string;
  readonly createdAt: string;
}

export interface TurnFile {
  readonly tabId: string;
  readonly viewKey: string;
  readonly document: FileDocument;
}

export interface PanelLayout {
  readonly summaryOpen?: boolean;
  readonly resolvedThreads?: ThreadResolutions;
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

export type FileClose = {
  readonly token: string;
  readonly file: FileDocument;
  readonly tabId: string;
  readonly note?: import("../types/toolOptions").FileNote | null;
  readonly viewKey: string;
};

export type WorkspaceMode = "read" | "write" | "discuss" | "coordinate" | "propose" | "workspace";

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
  readonly projectThreads: ProjectThreadView;
  readonly composerMode: WorkspaceMode;
  readonly workspaceSuggestions?: true;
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
  readonly composerReferences: readonly import("../types/composer").ComposerReference[];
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

export interface SessionView extends PanelLayout, ComposerView, DocumentCollection {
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
    readonly target: import("../types/toolOptions").ReviewAnchor;
    readonly comment: string;
  };
  readonly browserAnnotationMode: boolean;
  readonly browserAnnotationExit?: boolean;
  readonly browserAnnotations: readonly BrowserAnnotationItem[];
  readonly annotationDelivery?: string;
  readonly unifiedAnnotations: readonly UnifiedAnnotationItem[];
  readonly toolViews: ReadonlyMap<string, import("../types/toolOptions").ToolOptions>;
  readonly fullComposerCollapsed: boolean;
  readonly closedTabUndoStack: readonly WorkspaceTabDescriptor[];
}
