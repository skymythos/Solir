import { COORDINATION_INTENT_PARSERS } from "../types/parseCoordination";
import type { ProjectConfigScriptPhase } from "@solir/protocol";
import { workspaceLimits, canonicalFilePath } from "../types/workspace";
import { parseReviewAnchor } from "../types/parseReviewAnchor";
import { parseToolOptions } from "../types/parseToolOptions";
import { maximumPort, parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { ParsedIntentResult } from "./parseTypes";
import { parseNonNegInt, WORKSPACE_GIT_INTENT_PARSERS } from "./parseWorkspaceGitOps";
import type { IntentByKind } from "./types";

const maximumLineGap = 1000000;

const SCRIPT_PHASES: ReadonlySet<string> = new Set<ProjectConfigScriptPhase>([
  "setup",
  "archive",
  "scripts",
]);

function parseFileSave(intent: IntentByKind<"file.save">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const relPath = parseNonEmptyTrimmed(intent.relPath);
  if (!projectId || !relPath) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "file.save",
      projectId,
      relPath,
      content: intent.content,
      expectedRevision: parseOptionalNonEmptyTrimmed(intent.expectedRevision),
    },
  };
}

function parseFileCreateDir(intent: IntentByKind<"file.createDir">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const relPath = parseNonEmptyTrimmed(intent.relPath);
  if (!projectId || !relPath) return { ok: false };
  return { ok: true, intent: { kind: "file.createDir", projectId, relPath } };
}

function parseFileRenamePath(intent: IntentByKind<"file.renamePath">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const oldPath = parseNonEmptyTrimmed(intent.oldPath);
  const newPath = parseNonEmptyTrimmed(intent.newPath);
  if (!projectId || !oldPath || !newPath) return { ok: false };
  return { ok: true, intent: { kind: "file.renamePath", projectId, oldPath, newPath } };
}

function parseFileDeletePath(intent: IntentByKind<"file.deletePath">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const relPath = parseNonEmptyTrimmed(intent.relPath);
  if (!projectId || !relPath) return { ok: false };
  return { ok: true, intent: { kind: "file.deletePath", projectId, relPath } };
}

function parseProjectConfigGet(intent: IntentByKind<"projectConfig.get">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return { ok: true, intent: { kind: "projectConfig.get", projectId } };
}

function parseProjectConfigRunScript(
  intent: IntentByKind<"projectConfig.runScript">
): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const scriptName = parseNonEmptyTrimmed(intent.scriptName);
  if (!projectId || !scriptName || !SCRIPT_PHASES.has(intent.phase)) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "projectConfig.runScript",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      phase: intent.phase,
      scriptName,
      approveTrust: Boolean(intent.approveTrust),
    },
  };
}

function parsePortsList(intent: IntentByKind<"ports.list">): ParsedIntentResult {
  return {
    ok: true,
    intent: { kind: "ports.list", projectId: parseOptionalNonEmptyTrimmed(intent.projectId) },
  };
}

function parsePortsKill(intent: IntentByKind<"ports.kill">): ParsedIntentResult {
  const port = parseNonNegInt(intent.port, 0);
  if (!Number.isInteger(intent.pid) || intent.pid <= 0 || port === null || port > maximumPort) {
    return { ok: false, toast: "Valid process PID is required" };
  }
  return {
    ok: true,
    intent: {
      kind: "ports.kill",
      pid: intent.pid,
      port,
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
    },
  };
}

function parseGithubPrStatus(intent: IntentByKind<"githubPr.status">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "githubPr.status",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
    },
  };
}

function parseGithubPrCreate(intent: IntentByKind<"githubPr.create">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const title = parseNonEmptyTrimmed(intent.title);
  if (!projectId || !title) {
    return { ok: false, toast: "Pull request title is required" };
  }
  return {
    ok: true,
    intent: {
      kind: "githubPr.create",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      title,
      body: intent.body ?? "",
      baseBranch: parseOptionalNonEmptyTrimmed(intent.baseBranch),
      draft: Boolean(intent.draft),
    },
  };
}

export const WORKSPACE_OPS_INTENT_PARSERS = {
  "tool.adjust": (intent: IntentByKind<"tool.adjust">): ParsedIntentResult => {
    const options = parseToolOptions(intent.options);
    if (!intent.tabId || !intent.viewKey || !options) return { ok: false };
    return { ok: true, intent: { ...intent, options } };
  },
  "review.media": (intent: IntentByKind<"review.media">): ParsedIntentResult => {
    const { path } = intent;
    if (
      !path ||
      path.length > workspaceLimits.path ||
      canonicalFilePath(path) !== path ||
      !/[.](pdf|png|jpe?g|gif|webp|bmp|ico)$/i.test(path)
    )
      return { ok: false };
    return { ok: true, intent };
  },
  "review.context": (intent: IntentByKind<"review.context">): ParsedIntentResult => {
    const { gap, path, direction } = intent;
    if (!Number.isSafeInteger(gap) || gap < 0 || gap > maximumLineGap) return { ok: false };
    if (!path || path.length > workspaceLimits.path || !["up", "down", "all"].includes(direction))
      return { ok: false };
    return { ok: true, intent };
  },
  "review.compose": (intent: IntentByKind<"review.compose">): ParsedIntentResult => {
    if (typeof intent.comment !== "string") return { ok: false };
    if (intent.target == null) return { ok: true, intent };
    const target = parseReviewAnchor(intent.target);
    if (!target) return { ok: false };
    return { ok: true, intent: { ...intent, target } };
  },
  "files.search": (intent: IntentByKind<"files.search">): ParsedIntentResult => {
    const { directory, query, fileMask, id, viewKey } = intent;
    if (
      !id ||
      !viewKey ||
      id.length > workspaceLimits.requestId ||
      directory.length > workspaceLimits.path ||
      canonicalFilePath(directory) !== directory
    )
      return { ok: false };
    if (
      !query.trim() ||
      [...query].length > workspaceLimits.query ||
      fileMask.length > workspaceLimits.mask ||
      /[\0\r\n]/.test(query + fileMask)
    )
      return { ok: false };
    return { ok: true, intent };
  },
  "files.endSearch": (intent: IntentByKind<"files.endSearch">): ParsedIntentResult => {
    if (!intent.id || intent.id.length > workspaceLimits.requestId) return { ok: false };
    return { ok: true, intent };
  },
  "files.browse": (intent: IntentByKind<"files.browse">): ParsedIntentResult => {
    const { directory, filter } = intent;
    if (
      directory !== undefined &&
      (filter !== undefined ||
        directory.length > workspaceLimits.path ||
        canonicalFilePath(directory) !== directory)
    )
      return { ok: false };
    if (filter !== undefined && (!filter.trim() || filter.length > workspaceLimits.filter))
      return { ok: false };
    return { ok: true, intent: { ...intent, filter: filter?.trim() } };
  },
  "file.saveCopy": (intent: IntentByKind<"file.saveCopy">): ParsedIntentResult => {
    if (!intent.path || canonicalFilePath(intent.path) !== intent.path) return { ok: false };
    return { ok: true, intent };
  },
  "review.read": (intent: IntentByKind<"review.read">): ParsedIntentResult => ({
    ok: true,
    intent,
  }),
  "file.attribution": (intent: IntentByKind<"file.attribution">): ParsedIntentResult => ({
    ok: true,
    intent,
  }),
  "file.edit": (intent: IntentByKind<"file.edit">): ParsedIntentResult => {
    if (!intent.tabId || !intent.viewKey || typeof intent.content !== "string")
      return { ok: false };
    return { ok: true, intent };
  },
  "file.save": parseFileSave,
  "file.createDir": parseFileCreateDir,
  "file.renamePath": parseFileRenamePath,
  "file.deletePath": parseFileDeletePath,
  ...WORKSPACE_GIT_INTENT_PARSERS,
  ...COORDINATION_INTENT_PARSERS,
  "projectConfig.get": parseProjectConfigGet,
  "projectConfig.runScript": parseProjectConfigRunScript,
  "ports.list": parsePortsList,
  "ports.kill": parsePortsKill,
  "githubPr.status": parseGithubPrStatus,
  "githubPr.create": parseGithubPrCreate,
} as const;
