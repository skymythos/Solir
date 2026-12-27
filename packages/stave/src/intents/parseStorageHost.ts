import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { NonEmptyTrimmedString } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

function parseWorkspaceOpenInHost(
  intent: IntentByKind<"workspace.openInHost">
): ParsedIntentResult {
  const path = parseNonEmptyTrimmed(intent.path);
  if (!path) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "workspace.openInHost",
      path,
      app: parseOptionalNonEmptyTrimmed(intent.app),
    },
  };
}

function parseCategoryIdList(raw: readonly string[]): readonly NonEmptyTrimmedString[] {
  const out: NonEmptyTrimmedString[] = [];
  for (const entry of raw) {
    const clean = parseNonEmptyTrimmed(entry);
    if (clean) out.push(clean);
  }
  return out;
}

function parseStorageCleanupRun(intent: IntentByKind<"storage.cleanupRun">): ParsedIntentResult {
  const categoryIds = parseCategoryIdList(intent.categoryIds);
  const compactColdSessions = Boolean(intent.compactColdSessions);
  const rebuildSearchIndex = Boolean(intent.rebuildSearchIndex);
  if (categoryIds.length === 0 && !compactColdSessions && !rebuildSearchIndex) {
    return { ok: false, toast: "Select at least one cleanup action" };
  }
  return {
    ok: true,
    intent: {
      kind: "storage.cleanupRun",
      categoryIds,
      compactColdSessions,
      rebuildSearchIndex,
    },
  };
}

export const STORAGE_HOST_INTENT_PARSERS = {
  "workspace.openInHost": parseWorkspaceOpenInHost,
  "storage.cleanupRun": parseStorageCleanupRun,
} as const;
