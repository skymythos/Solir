import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

function parseUpdaterCheck(intent: IntentByKind<"updater.check">): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "updater.check",
      manifestJson: parseOptionalNonEmptyTrimmed(intent.manifestJson),
      channel: parseOptionalNonEmptyTrimmed(intent.channel),
    },
  };
}

function parseUpdaterStage(intent: IntentByKind<"updater.stage">): ParsedIntentResult {
  const manifestJson = parseNonEmptyTrimmed(intent.manifestJson);
  const bundlePath = parseNonEmptyTrimmed(intent.bundlePath);
  if (!manifestJson || !bundlePath) {
    return { ok: false, toast: "Update manifest and bundle path are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "updater.stage",
      manifestJson,
      bundlePath,
      ed25519SigHex: parseOptionalNonEmptyTrimmed(intent.ed25519SigHex),
      mlDsa87SigHex: parseOptionalNonEmptyTrimmed(intent.mlDsa87SigHex),
      ed25519PubHex: parseOptionalNonEmptyTrimmed(intent.ed25519PubHex),
      mlDsa87PubHex: parseOptionalNonEmptyTrimmed(intent.mlDsa87PubHex),
    },
  };
}

export const IM_UPDATER_INTENT_PARSERS = {
  "updater.check": parseUpdaterCheck,
  "updater.stage": parseUpdaterStage,
} as const;
