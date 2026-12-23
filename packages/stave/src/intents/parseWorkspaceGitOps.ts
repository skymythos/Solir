import type { GitBranchAction, GitLogAndSyncAction, GitStashAction } from "@solir/protocol";
import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const BRANCH_ACTIONS: ReadonlySet<string> = new Set<GitBranchAction>([
  "list",
  "checkout",
  "create",
  "delete",
]);
const STASH_ACTIONS: ReadonlySet<string> = new Set<GitStashAction>(["list", "push", "pop", "drop"]);
const LOG_SYNC_ACTIONS: ReadonlySet<string> = new Set<GitLogAndSyncAction>([
  "log",
  "fetch",
  "pull",
  "push",
  "repack",
]);

function parsePathList(raw: readonly string[] | undefined): readonly NonEmptyTrimmedString[] {
  if (!raw) return [];
  const out: NonEmptyTrimmedString[] = [];
  for (const entry of raw) {
    const clean = parseNonEmptyTrimmed(entry);
    if (clean) out.push(clean);
  }
  return out;
}

export function parseNonNegInt(raw: number | undefined, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (!Number.isInteger(raw) || raw < 0) return null;
  return raw;
}

function parseGitStatus(intent: IntentByKind<"git.status">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "git.status",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
    },
  };
}

function parseGitStageUnstage(intent: IntentByKind<"git.stageUnstage">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const paths = parsePathList(intent.paths);
  if (!projectId || !intent.reviewId || !paths.length || paths.length !== intent.paths.length)
    return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "git.stageUnstage",
      reviewId: intent.reviewId,
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      paths,
      stage: Boolean(intent.stage),
    },
  };
}

function parseGitHunk(intent: IntentByKind<"git.changeHunk">): ParsedIntentResult {
  if (
    !intent.reviewId ||
    !intent.projectId ||
    !intent.path ||
    !intent.patch ||
    intent.patch.length > 32768 ||
    !["stage", "unstage", "discard"].includes(intent.action)
  )
    return { ok: false };
  return { ok: true, intent };
}

function parseGitDiscard(intent: IntentByKind<"git.discard">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const paths = parsePathList(intent.paths);
  if (!projectId || !intent.reviewId || paths.length === 0 || paths.length !== intent.paths.length)
    return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "git.discard",
      reviewId: intent.reviewId,
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      paths,
      includeUntracked: Boolean(intent.includeUntracked),
    },
  };
}

function parseGitCommit(intent: IntentByKind<"git.commit">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  if (!intent.reviewId) return { ok: false };
  const message = parseNonEmptyTrimmed(intent.message);
  if (!message) {
    return { ok: false, toast: "Commit message is required" };
  }
  return {
    ok: true,
    intent: {
      kind: "git.commit",
      reviewId: intent.reviewId,
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      message,
      includePaths: parsePathList(intent.includePaths),
    },
  };
}

function parseGitBranches(intent: IntentByKind<"git.branches">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId || !BRANCH_ACTIONS.has(intent.action)) return { ok: false };
  const branchName = parseOptionalNonEmptyTrimmed(intent.branchName);
  if (intent.action !== "list" && !branchName) {
    return { ok: false, toast: "Branch name is required" };
  }
  return {
    ok: true,
    intent: {
      kind: "git.branches",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      action: intent.action,
      branchName,
      startPoint: parseOptionalNonEmptyTrimmed(intent.startPoint),
      force: Boolean(intent.force),
    },
  };
}

function parseGitStash(intent: IntentByKind<"git.stash">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId || !STASH_ACTIONS.has(intent.action)) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "git.stash",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      action: intent.action,
      message: parseOptionalNonEmptyTrimmed(intent.message),
      ref: parseOptionalNonEmptyTrimmed(intent.ref),
    },
  };
}

function parseGitLogAndSync(intent: IntentByKind<"git.logAndSync">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const limit = parseNonNegInt(intent.limit, 0);
  if (!projectId || !LOG_SYNC_ACTIONS.has(intent.action) || limit === null) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "git.logAndSync",
      projectId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      action: intent.action,
      limit,
    },
  };
}

export const WORKSPACE_GIT_INTENT_PARSERS = {
  "git.status": parseGitStatus,
  "git.stageUnstage": parseGitStageUnstage,
  "git.changeHunk": parseGitHunk,
  "git.discard": parseGitDiscard,
  "git.commit": parseGitCommit,
  "git.branches": parseGitBranches,
  "git.stash": parseGitStash,
  "git.logAndSync": parseGitLogAndSync,
} as const;
