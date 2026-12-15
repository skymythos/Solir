import type { ImProviderName } from "@solir/protocol";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const IM_PROVIDERS: ReadonlySet<string> = new Set<ImProviderName>(["feishu", "slack", "dingtalk"]);

function parseImChannelUpsert(intent: IntentByKind<"im.channelUpsert">): ParsedIntentResult {
  if (!IM_PROVIDERS.has(intent.provider)) return { ok: false };
  const displayName = parseNonEmptyTrimmed(intent.displayName);
  const appId = parseNonEmptyTrimmed(intent.appId);
  if (!displayName || !appId) {
    return { ok: false, toast: "Display name and App ID are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "im.channelUpsert",
      id: parseOptionalNonEmptyTrimmed(intent.id),
      provider: intent.provider,
      displayName,
      appId,
      defaultChatId: parseOptionalNonEmptyTrimmed(intent.defaultChatId),
      defaultProjectId: parseOptionalNonEmptyTrimmed(intent.defaultProjectId),
      locale: parseOptionalNonEmptyTrimmed(intent.locale),
      enabled: intent.enabled ?? true,
      allowNonRedlineApproval: Boolean(intent.allowNonRedlineApproval),
      credentialKeyRef: parseOptionalNonEmptyTrimmed(intent.credentialKeyRef),
    },
  };
}

function parseImChannelToggle(intent: IntentByKind<"im.channelToggle">): ParsedIntentResult {
  const id = parseNonEmptyTrimmed(intent.id);
  if (!id) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "im.channelToggle",
      id,
      enabled: Boolean(intent.enabled),
    },
  };
}

function parseImChannelDelete(intent: IntentByKind<"im.channelDelete">): ParsedIntentResult {
  const id = parseNonEmptyTrimmed(intent.id);
  if (!id) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "im.channelDelete",
      id,
    },
  };
}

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
  "im.channelUpsert": parseImChannelUpsert,
  "im.channelToggle": parseImChannelToggle,
  "im.channelDelete": parseImChannelDelete,
  "updater.check": parseUpdaterCheck,
  "updater.stage": parseUpdaterStage,
} as const;
