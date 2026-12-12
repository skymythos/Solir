import { isPlainRecord, parseJsonPointer } from "../a2ui/engine";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

export function parseA2uiSetDataValue(
  intent: IntentByKind<"a2ui.setDataValue">
): ParsedIntentResult {
  const blockId = parseNonEmptyTrimmed(intent.blockId);
  if (!blockId || typeof intent.path !== "string") return { ok: false };
  const trimmedPath = intent.path.trim();
  if (!trimmedPath.startsWith("/") || !parseJsonPointer(trimmedPath)) {
    return { ok: false };
  }
  return {
    ok: true,
    intent: {
      kind: "a2ui.setDataValue",
      blockId,
      path: trimmedPath,
      value: intent.value ?? null,
    },
  };
}

export function parseA2uiSubmitAction(
  intent: IntentByKind<"a2ui.submitAction">
): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  const blockId = parseNonEmptyTrimmed(intent.blockId);
  const surfaceId = parseNonEmptyTrimmed(intent.surfaceId);
  const sourceComponentId = parseNonEmptyTrimmed(intent.sourceComponentId);
  const actionName = parseNonEmptyTrimmed(intent.actionName);
  if (!sessionId || !blockId || !surfaceId || !sourceComponentId || !actionName) {
    return { ok: false };
  }
  if (!isPlainRecord(intent.context)) {
    return { ok: false };
  }
  return {
    ok: true,
    intent: {
      kind: "a2ui.submitAction",
      sessionId,
      blockId,
      surfaceId,
      sourceComponentId,
      actionName,
      context: intent.context,
      idempotencyKey: parseOptionalNonEmptyTrimmed(intent.idempotencyKey),
    },
  };
}
