import type { ProjectConfigScriptPhase } from "@solir/protocol";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import { parseNonNegInt, WORKSPACE_GIT_INTENT_PARSERS } from "./parseWorkspaceGitOps";
import type { IntentByKind } from "./types";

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
  if (!Number.isInteger(intent.pid) || intent.pid <= 0 || port === null || port > 65535) {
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
  "projectConfig.get": parseProjectConfigGet,
  "projectConfig.runScript": parseProjectConfigRunScript,
  "ports.list": parsePortsList,
  "ports.kill": parsePortsKill,
  "githubPr.status": parseGithubPrStatus,
  "githubPr.create": parseGithubPrCreate,
} as const;
