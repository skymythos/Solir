import type { WorkspaceLayoutMode } from "@solir/protocol";
import type { AdeModeId, PinnedDestinationId } from "../state/store";
import type { JsonObject } from "../types/json";

export type WorkspaceTabInput = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly targetId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly pinned?: boolean;
  readonly order: number;
  readonly isPreview?: boolean;
  readonly openerTabId?: string;
};

export type WorkspaceTabAppIntent =
  | ({
      readonly kind: "workspaceTab.upsert";
      readonly tab: WorkspaceTabInput;
      readonly activate?: boolean;
      readonly layoutMode?: WorkspaceLayoutMode;
    } & JsonObject)
  | ({ readonly kind: "workspaceTab.close"; readonly tabId: string } & JsonObject)
  | ({
      readonly kind: "workspaceTab.select";
      readonly tabId: string;
      readonly layoutMode?: WorkspaceLayoutMode;
    } & JsonObject)
  | ({
      readonly kind: "workspaceTab.reorder";
      readonly tabIds: readonly string[];
    } & JsonObject)
  | ({ readonly kind: "workspaceTab.promote"; readonly tabId: string } & JsonObject)
  | ({ readonly kind: "workspaceTab.undoClose" } & JsonObject)
  | ({
      readonly kind: "workspaceTab.cycleFocus";
      readonly direction: "prev" | "next";
    } & JsonObject)
  | ({ readonly kind: "workspace.setLayoutMode"; readonly mode: WorkspaceLayoutMode } & JsonObject)
  | ({ readonly kind: "workspace.cycleLayoutMode" } & JsonObject)
  | ({
      readonly kind: "workspace.setFullComposerCollapsed";
      readonly collapsed: boolean;
    } & JsonObject);

export type AdeNavigationAppIntent =
  | ({ readonly kind: "ade.setMode"; readonly mode: AdeModeId } & JsonObject)
  | ({
      readonly kind: "ade.selectDestination";
      readonly destination: PinnedDestinationId;
    } & JsonObject)
  | ({
      readonly kind: "ade.setPinnedDestinations";
      readonly destinations: readonly PinnedDestinationId[];
    } & JsonObject)
  | ({ readonly kind: "ade.setReviewRailOpen"; readonly open: boolean } & JsonObject);

export type WorktreeAppIntent =
  | ({ readonly kind: "worktree.list"; readonly projectId: string } & JsonObject)
  | ({
      readonly kind: "worktree.create";
      readonly projectId: string;
      readonly name: string;
      readonly branch?: string;
      readonly baseRef?: string;
    } & JsonObject)
  | ({
      readonly kind: "worktree.delete";
      readonly projectId: string;
      readonly worktreeId?: string;
      readonly path?: string;
      readonly force?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "worktree.select";
      readonly projectId: string;
      readonly path: string;
    } & JsonObject)
  | ({
      readonly kind: "project.refreshDiff";
      readonly projectId: string;
      readonly sessionId?: string;
    } & JsonObject)
  | ({
      readonly kind: "project.readFile";
      readonly projectId?: string;
      readonly path: string;
      readonly line?: number;
    } & JsonObject);

export type ProjectKnowledgeAppIntent =
  | ({ readonly kind: "project.loadMemory"; readonly projectId: string } & JsonObject)
  | ({
      readonly kind: "project.saveMemory";
      readonly projectId: string;
      readonly content: string;
      readonly expectedRevision?: string;
    } & JsonObject)
  | ({ readonly kind: "project.loadArtifacts"; readonly projectId: string } & JsonObject)
  | ({
      readonly kind: "project.readArtifact";
      readonly projectId: string;
      readonly path: string;
    } & JsonObject)
  | ({
      readonly kind: "project.deleteArtifact";
      readonly projectId: string;
      readonly path: string;
    } & JsonObject)
  | ({ readonly kind: "project.clearSelectedArtifact" } & JsonObject);

export type AdeAppIntent =
  | WorkspaceTabAppIntent
  | AdeNavigationAppIntent
  | WorktreeAppIntent
  | ProjectKnowledgeAppIntent;
