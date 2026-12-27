import type { ToolAppIntent } from "./toolTypes";
import type {
  GitBranchAction,
  GitLogAndSyncAction,
  GitStashAction,
  ProjectConfigScriptPhase,
} from "@solir/protocol";
import type { JsonObject } from "../types/json";
import type { NonEmptyTrimmedString } from "./parsePrimitives";

export type WorkspaceOpsAppIntent =
  | ({
      readonly kind: "git.changeHunk";
      readonly reviewId: string;
      readonly projectId: string;
      readonly sessionId?: string;
      readonly path: string;
      readonly patch: string;
      readonly action: "stage" | "unstage" | "discard";
    } & JsonObject)
  | ToolAppIntent
  | ({
      readonly kind: "file.edit";
      readonly tabId: string;
      readonly viewKey: string;
      readonly content: string;
    } & JsonObject)
  | ({
      readonly kind: "file.save";
      readonly projectId: string;
      readonly relPath: string;
      readonly content: string;
      readonly expectedRevision?: string;
    } & JsonObject)
  | ({
      readonly kind: "file.createDir";
      readonly projectId: string;
      readonly relPath: string;
    } & JsonObject)
  | ({
      readonly kind: "file.renamePath";
      readonly projectId: string;
      readonly oldPath: string;
      readonly newPath: string;
    } & JsonObject)
  | ({
      readonly kind: "file.deletePath";
      readonly projectId: string;
      readonly relPath: string;
    } & JsonObject)
  | ({
      readonly kind: "git.status";
      readonly projectId: string;
      readonly sessionId?: string;
    } & JsonObject)
  | ({
      readonly kind: "git.stageUnstage";
      readonly reviewId: string;
      readonly projectId: string;
      readonly sessionId?: string;
      readonly paths: readonly string[];
      readonly stage: boolean;
    } & JsonObject)
  | ({
      readonly kind: "git.discard";
      readonly reviewId: string;
      readonly projectId: string;
      readonly sessionId?: string;
      readonly paths: readonly string[];
      readonly includeUntracked?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "git.commit";
      readonly reviewId: string;
      readonly projectId: string;
      readonly sessionId?: string;
      readonly message: string;
      readonly includePaths?: readonly string[];
    } & JsonObject)
  | ({
      readonly kind: "git.branches";
      readonly projectId: string;
      readonly sessionId?: string;
      readonly action: GitBranchAction;
      readonly branchName?: string;
      readonly startPoint?: string;
      readonly force?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "git.stash";
      readonly projectId: string;
      readonly sessionId?: string;
      readonly action: GitStashAction;
      readonly message?: string;
      readonly ref?: string;
    } & JsonObject)
  | ({
      readonly kind: "git.logAndSync";
      readonly projectId: string;
      readonly sessionId?: string;
      readonly action: GitLogAndSyncAction;
      readonly limit?: number;
    } & JsonObject)
  | ({
      readonly kind: "projectConfig.get";
      readonly projectId: string;
    } & JsonObject)
  | ({
      readonly kind: "projectConfig.runScript";
      readonly projectId: string;
      readonly sessionId?: string;
      readonly phase: ProjectConfigScriptPhase;
      readonly scriptName: string;
      readonly approveTrust?: boolean;
    } & JsonObject)
  | ({
      readonly kind: "ports.list";
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "ports.kill";
      readonly pid: number;
      readonly port?: number;
      readonly projectId?: string;
    } & JsonObject)
  | ({
      readonly kind: "githubPr.status";
      readonly projectId: string;
      readonly sessionId?: string;
    } & JsonObject)
  | ({
      readonly kind: "githubPr.create";
      readonly projectId: string;
      readonly sessionId?: string;
      readonly title: string;
      readonly body?: string;
      readonly baseBranch?: string;
      readonly draft?: boolean;
    } & JsonObject);

export type WorkspaceOpsParsedOverrides = {
  readonly "file.save": {
    readonly kind: "file.save";
    readonly projectId: NonEmptyTrimmedString;
    readonly relPath: NonEmptyTrimmedString;
    readonly content: string;
    readonly expectedRevision?: NonEmptyTrimmedString;
  };
  readonly "file.createDir": {
    readonly kind: "file.createDir";
    readonly projectId: NonEmptyTrimmedString;
    readonly relPath: NonEmptyTrimmedString;
  };
  readonly "file.renamePath": {
    readonly kind: "file.renamePath";
    readonly projectId: NonEmptyTrimmedString;
    readonly oldPath: NonEmptyTrimmedString;
    readonly newPath: NonEmptyTrimmedString;
  };
  readonly "file.deletePath": {
    readonly kind: "file.deletePath";
    readonly projectId: NonEmptyTrimmedString;
    readonly relPath: NonEmptyTrimmedString;
  };
  readonly "git.status": {
    readonly kind: "git.status";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
  };
  readonly "git.stageUnstage": {
    readonly kind: "git.stageUnstage";
    readonly reviewId: string;
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly paths: readonly NonEmptyTrimmedString[];
    readonly stage: boolean;
  };
  readonly "git.discard": {
    readonly kind: "git.discard";
    readonly reviewId: string;
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly paths: readonly NonEmptyTrimmedString[];
    readonly includeUntracked: boolean;
  };
  readonly "git.commit": {
    readonly kind: "git.commit";
    readonly reviewId: string;
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly message: string;
    readonly includePaths: readonly NonEmptyTrimmedString[];
  };
  readonly "git.branches": {
    readonly kind: "git.branches";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly action: GitBranchAction;
    readonly branchName?: NonEmptyTrimmedString;
    readonly startPoint?: NonEmptyTrimmedString;
    readonly force: boolean;
  };
  readonly "git.stash": {
    readonly kind: "git.stash";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly action: GitStashAction;
    readonly message?: NonEmptyTrimmedString;
    readonly ref?: NonEmptyTrimmedString;
  };
  readonly "git.logAndSync": {
    readonly kind: "git.logAndSync";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly action: GitLogAndSyncAction;
    readonly limit: number;
  };
  readonly "projectConfig.get": {
    readonly kind: "projectConfig.get";
    readonly projectId: NonEmptyTrimmedString;
  };
  readonly "projectConfig.runScript": {
    readonly kind: "projectConfig.runScript";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly phase: ProjectConfigScriptPhase;
    readonly scriptName: NonEmptyTrimmedString;
    readonly approveTrust: boolean;
  };
  readonly "ports.list": {
    readonly kind: "ports.list";
    readonly projectId?: NonEmptyTrimmedString;
  };
  readonly "ports.kill": {
    readonly kind: "ports.kill";
    readonly pid: number;
    readonly port: number;
    readonly projectId?: NonEmptyTrimmedString;
  };
  readonly "githubPr.status": {
    readonly kind: "githubPr.status";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
  };
  readonly "githubPr.create": {
    readonly kind: "githubPr.create";
    readonly projectId: NonEmptyTrimmedString;
    readonly sessionId?: NonEmptyTrimmedString;
    readonly title: NonEmptyTrimmedString;
    readonly body: string;
    readonly baseBranch?: NonEmptyTrimmedString;
    readonly draft: boolean;
  };
};
