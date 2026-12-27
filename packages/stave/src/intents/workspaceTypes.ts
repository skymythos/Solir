import type { ProjectOverviewSection } from "../types/workbench";
import type { WorkspaceLayoutMode, WorkspaceTabDescriptor } from "../types/workspace";
import type { JsonObject } from "../types/json";

export type WorkspaceTabAppIntent =
  | ({ readonly kind: "workspaceTab.new"; readonly afterId?: string } & JsonObject)
  | ({
      readonly kind: "workspaceTab.rename";
      readonly tabId: string;
      readonly title: string;
    } & JsonObject)
  | ({
      readonly kind: "workspace.setShortcuts";
      readonly order: readonly string[];
      readonly pins: readonly string[];
    } & JsonObject)
  | ({ readonly kind: "workspace.recordShortcut"; readonly id: string } & JsonObject)
  | ({ readonly kind: "workspace.resetShortcuts" } & JsonObject)
  | ({
      readonly kind: "workspaceTab.upsert";
      readonly tab: WorkspaceTabDescriptor;
      readonly activate?: boolean;
      readonly layoutMode?: WorkspaceLayoutMode;
    } & JsonObject)
  | ({
      readonly kind: "workspaceTab.closeMany";
      readonly viewKey: string;
      readonly tabIds: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "workspaceTab.resolveFileClose";
      readonly token: string;
      readonly discard: boolean;
    } & JsonObject)
  | ({ readonly kind: "workspaceTab.close"; readonly tabId: string } & JsonObject)
  | ({
      readonly kind: "workspaceTab.select";
      readonly replaceTabId?: string;
      readonly tabId: string;
      readonly layoutMode?: WorkspaceLayoutMode;
    } & JsonObject)
  | ({
      readonly kind: "workspaceTab.reorder";
      readonly tabIds: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "workspaceTab.setPinned";
      readonly viewKey?: string;
      readonly tabId: string;
      readonly pinned: boolean;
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

export type WorkspaceAppIntent =
  | ({
      readonly kind: "nav.openProjectOverview";
      readonly section: ProjectOverviewSection;
    } & JsonObject)
  | ({ readonly kind: "ui.dismissThreadTab"; readonly sessionId: string } & JsonObject)
  | WorkspaceTabAppIntent
  | WorktreeAppIntent
  | ProjectKnowledgeAppIntent;
