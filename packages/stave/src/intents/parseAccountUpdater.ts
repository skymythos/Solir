import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

function parseTrimmedStringList(
  raw: readonly string[] | undefined
): readonly NonEmptyTrimmedString[] {
  if (!raw) return [];
  const out: NonEmptyTrimmedString[] = [];
  for (const entry of raw) {
    const clean = parseNonEmptyTrimmed(entry);
    if (clean) out.push(clean);
  }
  return out;
}

function parseOptionalInt(raw: number | undefined, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (!Number.isInteger(raw)) return null;
  return raw;
}

function parseOptionalNonNegInt(raw: number | undefined): number | null | undefined {
  if (raw === undefined) return undefined;
  if (!Number.isInteger(raw) || raw < 0) return null;
  return raw;
}

function parseProfileUpsert(intent: IntentByKind<"sandbox.profileUpsert">): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  if (!name) {
    return { ok: false, toast: "Account profile name is required" };
  }
  const priority = parseOptionalInt(intent.priority, 0);
  if (priority === null) {
    return { ok: false, toast: "Account profile priority must be an integer" };
  }
  return {
    ok: true,
    intent: {
      kind: "sandbox.profileUpsert",
      id: parseOptionalNonEmptyTrimmed(intent.id),
      name,
      priority,
      emailHint: parseOptionalNonEmptyTrimmed(intent.emailHint),
    },
  };
}

function parseProfileDelete(intent: IntentByKind<"sandbox.profileDelete">): ParsedIntentResult {
  const id = parseNonEmptyTrimmed(intent.id);
  if (!id) return { ok: false };
  if (id === "default") {
    return { ok: false, toast: "Default account profile cannot be deleted" };
  }
  return { ok: true, intent: { kind: "sandbox.profileDelete", id } };
}

function parseProfileSetActive(
  intent: IntentByKind<"sandbox.profileSetActive">
): ParsedIntentResult {
  const profileId = parseNonEmptyTrimmed(intent.profileId);
  if (!profileId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "sandbox.profileSetActive",
      profileId,
      sessionId: parseOptionalNonEmptyTrimmed(intent.sessionId),
      resumeAfterSwitch: Boolean(intent.resumeAfterSwitch),
    },
  };
}

function parseProfileSetFailover(
  intent: IntentByKind<"sandbox.profileSetFailover">
): ParsedIntentResult {
  const toolId = parseNonEmptyTrimmed(intent.toolId);
  if (!toolId) return { ok: false };
  const defaultCooldownSeconds = parseOptionalNonNegInt(intent.defaultCooldownSeconds);
  if (defaultCooldownSeconds === null) {
    return { ok: false, toast: "Cooldown seconds must be a non-negative integer" };
  }
  let failoverProfileIds: readonly NonEmptyTrimmedString[] | undefined;
  if (intent.failoverProfileIds !== undefined) {
    failoverProfileIds = parseTrimmedStringList(intent.failoverProfileIds);
  }
  return {
    ok: true,
    intent: {
      kind: "sandbox.profileSetFailover",
      toolId,
      autoSwitch: Boolean(intent.autoSwitch),
      failoverProfileIds,
      defaultCooldownSeconds,
    },
  };
}

function parseToolsCheckUpdates(intent: IntentByKind<"tools.checkUpdates">): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "tools.checkUpdates",
      toolIds: parseTrimmedStringList(intent.toolIds),
      forceRefresh: Boolean(intent.forceRefresh),
    },
  };
}

function parseToolsUpgrade(intent: IntentByKind<"tools.upgrade">): ParsedIntentResult {
  const toolId = parseNonEmptyTrimmed(intent.toolId);
  if (!toolId) return { ok: false };
  return { ok: true, intent: { kind: "tools.upgrade", toolId } };
}

function parseRateLimitDismiss(intent: IntentByKind<"rateLimit.dismiss">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return { ok: true, intent: { kind: "rateLimit.dismiss", sessionId } };
}

export const ACCOUNT_UPDATER_INTENT_PARSERS = {
  "sandbox.profileUpsert": parseProfileUpsert,
  "sandbox.profileDelete": parseProfileDelete,
  "sandbox.profileSetActive": parseProfileSetActive,
  "sandbox.profileSetFailover": parseProfileSetFailover,
  "tools.checkUpdates": parseToolsCheckUpdates,
  "tools.upgrade": parseToolsUpgrade,
  "rateLimit.dismiss": parseRateLimitDismiss,
} as const;
