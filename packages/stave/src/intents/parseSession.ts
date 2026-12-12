import type { ExecutionEnvironmentName } from "@solir/protocol";
import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { IntentByKind } from "./types";

const DEFAULT_SESSION_TITLE = "New Solir Session" as NonEmptyTrimmedString;

export type ParsedSessionOverrides = {
  readonly "session.create": {
    readonly kind: "session.create";
    readonly title: NonEmptyTrimmedString;
    readonly cli?: NonEmptyTrimmedString;
    readonly projectId?: NonEmptyTrimmedString;
    readonly agentProfileId?: NonEmptyTrimmedString;
    readonly parentSessionId?: NonEmptyTrimmedString;
    readonly useWorktree: boolean;
    readonly executionEnv?: ExecutionEnvironmentName;
    readonly clusterId?: NonEmptyTrimmedString;
  };
  readonly "session.fork": {
    readonly kind: "session.fork";
    readonly sessionId: NonEmptyTrimmedString;
    readonly newWorktree: boolean;
  };
  readonly "session.setArchived": {
    readonly kind: "session.setArchived";
    readonly sessionId: NonEmptyTrimmedString;
    readonly archived: boolean;
  };
  readonly "session.purgeArchived": {
    readonly kind: "session.purgeArchived";
    readonly sessionIds?: readonly NonEmptyTrimmedString[];
  };
  readonly "session.merge": {
    readonly kind: "session.merge";
    readonly sessionId: NonEmptyTrimmedString;
    readonly commitMessage?: NonEmptyTrimmedString;
    readonly cleanupWorktree: boolean;
  };
  readonly "block.toggleBookmark": {
    readonly kind: "block.toggleBookmark";
    readonly sessionId: NonEmptyTrimmedString;
    readonly blockId: NonEmptyTrimmedString;
  };
};

type SessionParseResult<T> = { readonly ok: true; readonly intent: T } | { readonly ok: false };

export function parseSessionCreate(
  intent: IntentByKind<"session.create">
): SessionParseResult<ParsedSessionOverrides["session.create"]> {
  const title = parseOptionalNonEmptyTrimmed(intent.title) ?? DEFAULT_SESSION_TITLE;
  return {
    ok: true,
    intent: {
      kind: "session.create",
      title,
      cli: parseOptionalNonEmptyTrimmed(intent.cli),
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
      agentProfileId: parseOptionalNonEmptyTrimmed(intent.agentProfileId),
      parentSessionId: parseOptionalNonEmptyTrimmed(intent.parentSessionId),
      useWorktree: Boolean(intent.useWorktree),
      executionEnv: intent.executionEnv,
      clusterId: parseOptionalNonEmptyTrimmed(intent.clusterId),
    },
  };
}

export function parseSessionFork(
  intent: IntentByKind<"session.fork">
): SessionParseResult<ParsedSessionOverrides["session.fork"]> {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.fork",
      sessionId,
      newWorktree: intent.newWorktree ?? false,
    },
  };
}

export function parseSessionSetArchived(
  intent: IntentByKind<"session.setArchived">
): SessionParseResult<ParsedSessionOverrides["session.setArchived"]> {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.setArchived",
      sessionId,
      archived: Boolean(intent.archived),
    },
  };
}

export function parseSessionMerge(
  intent: IntentByKind<"session.merge">
): SessionParseResult<ParsedSessionOverrides["session.merge"]> {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.merge",
      sessionId,
      commitMessage: parseOptionalNonEmptyTrimmed(intent.commitMessage),
      cleanupWorktree: Boolean(intent.cleanupWorktree),
    },
  };
}

export function parseSessionPurgeArchived(
  intent: IntentByKind<"session.purgeArchived">
): SessionParseResult<ParsedSessionOverrides["session.purgeArchived"]> {
  if (intent.sessionIds === undefined) {
    return {
      ok: true,
      intent: { kind: "session.purgeArchived", sessionIds: undefined },
    };
  }
  const seen = new Set<string>();
  const normalized: NonEmptyTrimmedString[] = [];
  for (const raw of intent.sessionIds) {
    const trimmed = parseNonEmptyTrimmed(raw);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    normalized.push(trimmed);
  }
  if (normalized.length === 0) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.purgeArchived",
      sessionIds: normalized,
    },
  };
}

export function parseBlockToggleBookmark(
  intent: IntentByKind<"block.toggleBookmark">
): SessionParseResult<ParsedSessionOverrides["block.toggleBookmark"]> {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  const blockId = parseNonEmptyTrimmed(intent.blockId);
  if (!sessionId || !blockId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "block.toggleBookmark",
      sessionId,
      blockId,
    },
  };
}
