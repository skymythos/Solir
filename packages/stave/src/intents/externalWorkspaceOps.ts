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
  reqBool,
  reqOneOf,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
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

function optStrArray(o: Obj, field: string, kind: string): readonly string[] | undefined {
  if (o[field] === undefined) return undefined;
  return reqStrArray(o, field, kind);
}

export const EXTERNAL_WORKSPACE_OPS_PARSERS: Readonly<
  Record<WorkspaceOpsIntentKind, (o: Obj) => WorkspaceOpsAppIntent>
> = {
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
  "git.stageUnstage": (o) => ({
    kind: "git.stageUnstage",
    projectId: reqStr(o, "projectId", "git.stageUnstage"),
    sessionId: optStr(o, "sessionId", "git.stageUnstage"),
    paths: optStrArray(o, "paths", "git.stageUnstage"),
    stage: reqBool(o, "stage", "git.stageUnstage"),
    all: optBool(o, "all", "git.stageUnstage"),
    patch: optStr(o, "patch", "git.stageUnstage"),
  }),
  "git.discard": (o) => ({
    kind: "git.discard",
    projectId: reqStr(o, "projectId", "git.discard"),
    sessionId: optStr(o, "sessionId", "git.discard"),
    paths: reqStrArray(o, "paths", "git.discard"),
    includeUntracked: optBool(o, "includeUntracked", "git.discard"),
  }),
  "git.commit": (o) => ({
    kind: "git.commit",
    projectId: reqStr(o, "projectId", "git.commit"),
    sessionId: optStr(o, "sessionId", "git.commit"),
    message: reqStr(o, "message", "git.commit"),
    amend: optBool(o, "amend", "git.commit"),
  }),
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
