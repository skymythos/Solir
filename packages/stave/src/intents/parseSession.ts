import type { ExecutionEnvironmentName } from "@solir/protocol";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { NonEmptyTrimmedString } from "./parsePrimitives";
import type { SessionRevertParsedOverrides } from "./sessionRevertTypes";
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
  readonly "session.mergeVerified": {
    readonly kind: "session.mergeVerified";
    readonly verificationRunId: NonEmptyTrimmedString;
    readonly sessionId: NonEmptyTrimmedString;
    readonly commit: NonEmptyTrimmedString;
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
  readonly "block.toggleBookmark": {
    readonly kind: "block.toggleBookmark";
    readonly sessionId: NonEmptyTrimmedString;
    readonly blockId: NonEmptyTrimmedString;
  };
};

type SessionParseResult<T> = { readonly ok: true; readonly intent: T } | { readonly ok: false };

function parseSessionCreate(
  intent: IntentByKind<"session.create">
): SessionParseResult<ParsedSessionOverrides["session.create"]> {
  return {
    ok: true,
    intent: {
      kind: "session.create",
      title: parseOptionalNonEmptyTrimmed(intent.title) ?? DEFAULT_SESSION_TITLE,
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

function parseSessionSetArchived(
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

function parseSessionPurgeArchived(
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

function parseBlockToggleBookmark(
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

function parseSessionRevert(
  intent: IntentByKind<"session.revert">
): SessionParseResult<SessionRevertParsedOverrides["session.revert"]> {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  const checkpointId = parseOptionalNonEmptyTrimmed(intent.checkpointId);
  let upToSeq: number | undefined;
  if (intent.upToSeq !== undefined) {
    if (!Number.isInteger(intent.upToSeq) || intent.upToSeq < 0) return { ok: false };
    upToSeq = intent.upToSeq;
  }
  const revertGit = Boolean(intent.revertGit);
  const revertChat = Boolean(intent.revertChat);
  if (!revertGit && !revertChat) return { ok: false };
  if (!checkpointId && upToSeq === undefined) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.revert",
      sessionId,
      checkpointId,
      upToSeq,
      revertGit,
      revertChat,
    },
  };
}

function parseSessionLoadBlocks(
  intent: IntentByKind<"session.loadBlocks">
): SessionParseResult<SessionRevertParsedOverrides["session.loadBlocks"]> {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "session.loadBlocks",
      sessionId,
      force: Boolean(intent.force),
      ...(intent.older && { older: true }),
    },
  };
}

export const SESSION_INTENT_PARSERS = {
  "session.create": parseSessionCreate,
  "session.purgeArchived": parseSessionPurgeArchived,
  "session.mergeVerified": (
    intent: IntentByKind<"session.mergeVerified">
  ): SessionParseResult<ParsedSessionOverrides["session.mergeVerified"]> => {
    const sessionId = parseNonEmptyTrimmed(intent.sessionId);
    const commit = parseNonEmptyTrimmed(intent.commit);
    const verificationRunId = parseNonEmptyTrimmed(intent.verificationRunId);
    if (!sessionId || !commit || !verificationRunId) return { ok: false };
    return {
      ok: true,
      intent: { kind: "session.mergeVerified", sessionId, commit, verificationRunId },
    };
  },
  "session.setArchived": parseSessionSetArchived,
  "block.toggleBookmark": parseBlockToggleBookmark,
  "session.revert": parseSessionRevert,
  "session.loadBlocks": parseSessionLoadBlocks,
} as const;
