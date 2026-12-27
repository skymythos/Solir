import { parseReviewAnchor } from "../types/parseReviewAnchor";
import type { TrustEntryKindName } from "@solir/protocol";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import { uniqueIds, positiveLimit, type NonEmptyTrimmedString } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const TRUST_ENTRY_KINDS: ReadonlySet<string> = new Set<TrustEntryKindName>([
  "workspace_setup",
  "lifecycle_hook",
  "plugin_manifest",
  "approval",
]);

const DEFAULT_AUDIT_LIMIT = 50;

export function normalizeUniqueTrimmedList(
  raw: readonly string[] | undefined
): readonly NonEmptyTrimmedString[] | undefined {
  if (raw === undefined) return undefined;
  return uniqueIds(raw);
}

function parseSetTrustEntry(intent: IntentByKind<"governance.setTrustEntry">): ParsedIntentResult {
  const id = parseNonEmptyTrimmed(intent.id);
  const subjectPath = parseNonEmptyTrimmed(intent.subjectPath);
  const contentSha256 = parseNonEmptyTrimmed(intent.contentSha256);
  if (!id || !subjectPath || !contentSha256 || !TRUST_ENTRY_KINDS.has(intent.entryKind)) {
    return { ok: false, toast: "Trust entry fields are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "governance.setTrustEntry",
      id,
      entryKind: intent.entryKind,
      subjectPath,
      contentSha256,
      trusted: Boolean(intent.trusted),
      capabilities: normalizeUniqueTrimmedList(intent.capabilities),
    },
  };
}

function parseRefreshAudit(intent: IntentByKind<"governance.refreshAudit">): ParsedIntentResult {
  const limit = positiveLimit(intent.limit, DEFAULT_AUDIT_LIMIT);
  if (limit === null) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "governance.refreshAudit",
      limit,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
    },
  };
}

function parseOverrideReceipt(
  intent: IntentByKind<"governance.overrideReceipt">
): ParsedIntentResult {
  const receiptId = parseNonEmptyTrimmed(intent.receiptId);
  if (!receiptId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "governance.overrideReceipt",
      receiptId,
      comment: parseOptionalNonEmptyTrimmed(intent.comment),
    },
  };
}

function parseAddDiffNote(intent: IntentByKind<"review.addDiffNote">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const comment = parseNonEmptyTrimmed(intent.comment);
  const target = parseReviewAnchor(intent);
  if (!projectId || !comment || !target) {
    return { ok: false, toast: "Review note comment is required" };
  }
  return {
    ok: true,
    intent: {
      kind: "review.addDiffNote",
      projectId,
      ...target,
      comment,
    },
  };
}

function parseRemoveDiffNote(intent: IntentByKind<"review.removeDiffNote">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const noteId = parseNonEmptyTrimmed(intent.noteId);
  if (!projectId || !noteId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "review.removeDiffNote", projectId, noteId },
  };
}

function parseClearDiffNotes(intent: IntentByKind<"review.clearDiffNotes">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  if (!projectId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "review.clearDiffNotes", projectId },
  };
}

function parseDeliverNotes(intent: IntentByKind<"review.deliverNotes">): ParsedIntentResult {
  const projectId = parseNonEmptyTrimmed(intent.projectId);
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!projectId || !sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "review.deliverNotes",
      projectId,
      sessionId,
      summaryPrompt: parseOptionalNonEmptyTrimmed(intent.summaryPrompt),
    },
  };
}

function parseAckSession(intent: IntentByKind<"attention.ackSession">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: { kind: "attention.ackSession", sessionId },
  };
}

export const ORCHESTRATION_GOVERNANCE_PARSERS = {
  "governance.setTrustEntry": parseSetTrustEntry,
  "governance.refreshAudit": parseRefreshAudit,
  "governance.overrideReceipt": parseOverrideReceipt,
  "review.addDiffNote": parseAddDiffNote,
  "review.removeDiffNote": parseRemoveDiffNote,
  "review.clearDiffNotes": parseClearDiffNotes,
  "review.deliverNotes": parseDeliverNotes,
  "attention.ackSession": parseAckSession,
} as const;
