import type {
  GitBranchAction,
  GitLogAndSyncAction,
  GitStashAction,
  ProjectConfigScriptPhase,
} from "@solir/protocol";
import {
  failExternalField as fail,
  optBool,
  optStr,
  reqOneOf,
  reqStr,
  type RawIntentObject as Obj,
} from "./externalFields";
import { parseReviewAnchor } from "./parseReviewAnchor";
import { parseToolOptions } from "./parseToolOptions";
import type { WorkspaceOpsAppIntent } from "./workspaceOpsTypes";

export type WorkspaceOpsIntentKind = WorkspaceOpsAppIntent["kind"];

const BRANCH_ACTIONS: readonly GitBranchAction[] = ["list", "checkout", "create", "delete"];
const STASH_ACTIONS: readonly GitStashAction[] = ["list", "push", "pop", "drop"];
const LOG_SYNC_ACTIONS: readonly GitLogAndSyncAction[] = ["log", "fetch", "pull", "push", "repack"];
const SCRIPT_PHASES: readonly ProjectConfigScriptPhase[] = ["setup", "archive", "scripts"];

function reqNum(o: Obj, field: string, kind: string): number {
  const v = o[field];
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

export const EXTERNAL_WORKSPACE_OPS_PARSERS: Readonly<
  Record<WorkspaceOpsIntentKind, (o: Obj) => WorkspaceOpsAppIntent>
> = {
  "tool.adjust": (o) => ({
    kind: "tool.adjust",
    tabId: reqStr(o, "tabId", "tool.adjust"),
    viewKey: reqStr(o, "viewKey", "tool.adjust"),
    options: parseToolOptions(o.options) ?? fail("tool.adjust", "options"),
  }),
  "review.media": (o) => ({ kind: "review.media", path: reqStr(o, "path", "review.media") }),
  "review.context": (o) => ({
    kind: "review.context",
    path: reqStr(o, "path", "review.context"),
    gap: reqNum(o, "gap", "review.context"),
    direction: reqOneOf(o, "direction", ["up", "down", "all"] as const),
  }),
  "review.compose": (o) => {
    const comment = reqStr(o, "comment", "review.compose");
    if (o.target == null) return { kind: "review.compose", comment, target: o.target };
    return {
      kind: "review.compose",
      comment,
      target: parseReviewAnchor(o.target) ?? fail("review.compose", "target"),
    };
  },
  "files.search": (o) => ({
    kind: "files.search",
    viewKey: reqStr(o, "viewKey", "files.search"),
    id: reqStr(o, "id", "files.search"),
    directory: reqStr(o, "directory", "files.search"),
    fileMask: reqStr(o, "fileMask", "files.search"),
    query: reqStr(o, "query", "files.search"),
  }),
  "files.endSearch": (o) => ({
    kind: "files.endSearch",
    id: reqStr(o, "id", "files.endSearch"),
    remember: optBool(o, "remember", "files.endSearch"),
  }),
  "files.browse": (o) => ({
    kind: "files.browse",
    directory: optStr(o, "directory", "files.browse"),
    filter: optStr(o, "filter", "files.browse"),
  }),
  "file.saveCopy": (o) => ({ kind: "file.saveCopy", path: reqStr(o, "path", "file.saveCopy") }),
  "review.read": () => ({ kind: "review.read" }),
  "file.attribution": () => ({ kind: "file.attribution" }),
  "file.edit": (o) => ({
    kind: "file.edit",
    tabId: reqStr(o, "tabId", "file.edit"),
    viewKey: reqStr(o, "viewKey", "file.edit"),
    content: reqStr(o, "content", "file.edit"),
  }),
  "file.save": (o) => ({
    kind: "file.save",
    projectId: reqStr(o, "projectId", "file.save"),
    relPath: reqStr(o, "relPath", "file.save"),
    content: reqStr(o, "content", "file.save"),
    expectedRevision: optStr(o, "expectedRevision", "file.save"),
  }),
  "file.createDir": (o) => ({
    kind: "file.createDir",
    projectId: reqStr(o, "projectId", "file.createDir"),
    relPath: reqStr(o, "relPath", "file.createDir"),
  }),
  "file.renamePath": (o) => ({
    kind: "file.renamePath",
    projectId: reqStr(o, "projectId", "file.renamePath"),
    oldPath: reqStr(o, "oldPath", "file.renamePath"),
    newPath: reqStr(o, "newPath", "file.renamePath"),
  }),
  "file.deletePath": (o) => ({
    kind: "file.deletePath",
    projectId: reqStr(o, "projectId", "file.deletePath"),
    relPath: reqStr(o, "relPath", "file.deletePath"),
  }),
  "git.status": (o) => ({
    kind: "git.status",
    projectId: reqStr(o, "projectId", "git.status"),
    sessionId: optStr(o, "sessionId", "git.status"),
  }),
  "git.stageUnstage": () => fail("git.stageUnstage", "localReview"),
  "git.changeHunk": () => fail("git.changeHunk", "localReview"),
  "git.discard": () => fail("git.discard", "localReview"),
  "git.commit": () => fail("git.commit", "localReview"),
  "git.branches": (o) => ({
    kind: "git.branches",
    projectId: reqStr(o, "projectId", "git.branches"),
    sessionId: optStr(o, "sessionId", "git.branches"),
    action: reqOneOf(o, "action", BRANCH_ACTIONS),
    branchName: optStr(o, "branchName", "git.branches"),
    startPoint: optStr(o, "startPoint", "git.branches"),
    force: optBool(o, "force", "git.branches"),
  }),
  "git.stash": (o) => ({
    kind: "git.stash",
    projectId: reqStr(o, "projectId", "git.stash"),
    sessionId: optStr(o, "sessionId", "git.stash"),
    action: reqOneOf(o, "action", STASH_ACTIONS),
    message: optStr(o, "message", "git.stash"),
    ref: optStr(o, "ref", "git.stash"),
  }),
  "git.logAndSync": (o) => ({
    kind: "git.logAndSync",
    projectId: reqStr(o, "projectId", "git.logAndSync"),
    sessionId: optStr(o, "sessionId", "git.logAndSync"),
    action: reqOneOf(o, "action", LOG_SYNC_ACTIONS),
    limit: optNum(o, "limit", "git.logAndSync"),
  }),
  "projectConfig.get": (o) => ({
    kind: "projectConfig.get",
    projectId: reqStr(o, "projectId", "projectConfig.get"),
  }),
  "projectConfig.runScript": (o) => ({
    kind: "projectConfig.runScript",
    projectId: reqStr(o, "projectId", "projectConfig.runScript"),
    sessionId: optStr(o, "sessionId", "projectConfig.runScript"),
    phase: reqOneOf(o, "phase", SCRIPT_PHASES),
    scriptName: reqStr(o, "scriptName", "projectConfig.runScript"),
    approveTrust: optBool(o, "approveTrust", "projectConfig.runScript"),
  }),
  "ports.list": (o) => ({
    kind: "ports.list",
    projectId: optStr(o, "projectId", "ports.list"),
  }),
  "ports.kill": (o) => ({
    kind: "ports.kill",
    pid: reqNum(o, "pid", "ports.kill"),
    port: optNum(o, "port", "ports.kill"),
    projectId: optStr(o, "projectId", "ports.kill"),
  }),
  "githubPr.status": (o) => ({
    kind: "githubPr.status",
    projectId: reqStr(o, "projectId", "githubPr.status"),
    sessionId: optStr(o, "sessionId", "githubPr.status"),
  }),
  "githubPr.create": (o) => ({
    kind: "githubPr.create",
    projectId: reqStr(o, "projectId", "githubPr.create"),
    sessionId: optStr(o, "sessionId", "githubPr.create"),
    title: reqStr(o, "title", "githubPr.create"),
    body: optStr(o, "body", "githubPr.create"),
    baseBranch: optStr(o, "baseBranch", "githubPr.create"),
    draft: optBool(o, "draft", "githubPr.create"),
  }),
};
