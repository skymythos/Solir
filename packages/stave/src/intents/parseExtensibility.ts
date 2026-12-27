import type { ConfigImportSourceName } from "@solir/protocol";
import { EXTENSIBILITY_RUNTIME_INTENT_PARSERS } from "./parseExtensibilityRuntime";
import { IM_UPDATER_INTENT_PARSERS } from "./parseImUpdater";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import { uniqueIds, positiveLimit, type NonEmptyTrimmedString } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const DEFAULT_AUTOMATION_HISTORY_LIMIT = 50;

const CONFIG_IMPORT_SOURCES: ReadonlySet<string> = new Set<ConfigImportSourceName>([
  "claude",
  "codex",
  "antigravity",
  "desktop",
]);

function normalizeImportSources(
  raw: readonly ConfigImportSourceName[] | undefined
): readonly ConfigImportSourceName[] | undefined | "invalid" {
  if (raw === undefined) return undefined;
  const seen = new Set<ConfigImportSourceName>();
  const out: ConfigImportSourceName[] = [];
  for (const item of raw) {
    if (!CONFIG_IMPORT_SOURCES.has(item)) return "invalid";
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function parseOptionalPluginSignedFields(intent: {
  readonly manifestJson?: string;
  readonly ed25519SigHex?: string;
  readonly mlDsa87SigHex?: string;
  readonly ed25519PubHex?: string;
  readonly mlDsa87PubHex?: string;
}) {
  return {
    manifestJson: parseOptionalNonEmptyTrimmed(intent.manifestJson),
    ed25519SigHex: parseOptionalNonEmptyTrimmed(intent.ed25519SigHex),
    mlDsa87SigHex: parseOptionalNonEmptyTrimmed(intent.mlDsa87SigHex),
    ed25519PubHex: parseOptionalNonEmptyTrimmed(intent.ed25519PubHex),
    mlDsa87PubHex: parseOptionalNonEmptyTrimmed(intent.mlDsa87PubHex),
  };
}

function parseHooksRefresh(intent: IntentByKind<"hooks.refresh">): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "hooks.refresh",
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
    },
  };
}

function parseHooksReload(intent: IntentByKind<"hooks.reload">): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "hooks.reload",
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
    },
  };
}

function parseHooksTest(intent: IntentByKind<"hooks.test">): ParsedIntentResult {
  const hookId = parseNonEmptyTrimmed(intent.hookId);
  if (!hookId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "hooks.test",
      hookId,
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
      sampleInputJson: parseOptionalNonEmptyTrimmed(intent.sampleInputJson),
    },
  };
}

function parseAutomationRefreshHistory(
  intent: IntentByKind<"automation.refreshHistory">
): ParsedIntentResult {
  const limit = positiveLimit(intent.limit, DEFAULT_AUTOMATION_HISTORY_LIMIT);
  if (limit === null) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "automation.refreshHistory",
      automationId: parseOptionalNonEmptyTrimmed(intent.automationId),
      limit,
    },
  };
}

function parsePluginChange(
  intent: IntentByKind<"plugins.install"> | IntentByKind<"plugins.update">
): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  const consentFingerprint = parseNonEmptyTrimmed(intent.consentFingerprint);
  if (!pluginId || !consentFingerprint) {
    return { ok: false, toast: "Plugin ID and consent fingerprint are required" };
  }
  const fields = { pluginId, consentFingerprint, ...parseOptionalPluginSignedFields(intent) };
  if (intent.kind === "plugins.install")
    return { ok: true, intent: { kind: intent.kind, ...fields } };
  return {
    ok: true,
    intent: { kind: intent.kind, ...fields, reconsentApproved: Boolean(intent.reconsentApproved) },
  };
}

function parsePluginsToggle(intent: IntentByKind<"plugins.toggle">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  if (!pluginId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "plugins.toggle",
      pluginId,
      enabled: Boolean(intent.enabled),
    },
  };
}

function parsePluginsRemove(intent: IntentByKind<"plugins.remove">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  if (!pluginId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "plugins.remove",
      pluginId,
    },
  };
}

function parseConfigImportPreview(
  intent: IntentByKind<"configImport.preview">
): ParsedIntentResult {
  const sources = normalizeImportSources(intent.sources);
  if (sources === "invalid") return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "configImport.preview",
      sources,
    },
  };
}

function parseConfigImportApply(intent: IntentByKind<"configImport.apply">): ParsedIntentResult {
  const candidateIds = uniqueIds(intent.candidateIds);
  if (candidateIds.length === 0) {
    return { ok: false, toast: "Select at least one item to import" };
  }
  return {
    ok: true,
    intent: {
      kind: "configImport.apply",
      candidateIds,
      targetProjectId: parseOptionalNonEmptyTrimmed(intent.targetProjectId),
    },
  };
}

function parseSessionImportPreview(
  intent: IntentByKind<"sessionImport.preview">
): ParsedIntentResult {
  let sources: readonly NonEmptyTrimmedString[] | undefined;
  if (intent.sources !== undefined) {
    sources = uniqueIds(intent.sources);
  }
  return {
    ok: true,
    intent: {
      kind: "sessionImport.preview",
      sources,
    },
  };
}

function parseSessionImportApply(intent: IntentByKind<"sessionImport.apply">): ParsedIntentResult {
  const candidateIds = uniqueIds(intent.candidateIds);
  if (candidateIds.length === 0) {
    return { ok: false, toast: "Select at least one session to import" };
  }
  return {
    ok: true,
    intent: {
      kind: "sessionImport.apply",
      candidateIds,
      targetProjectId: parseOptionalNonEmptyTrimmed(intent.targetProjectId),
    },
  };
}

export const EXTENSIBILITY_INTENT_PARSERS = {
  "hooks.refresh": parseHooksRefresh,
  "hooks.reload": parseHooksReload,
  "hooks.test": parseHooksTest,
  "automation.refreshHistory": parseAutomationRefreshHistory,
  "plugins.install": parsePluginChange,
  "plugins.update": parsePluginChange,
  "plugins.toggle": parsePluginsToggle,
  "plugins.remove": parsePluginsRemove,
  ...EXTENSIBILITY_RUNTIME_INTENT_PARSERS,
  "configImport.preview": parseConfigImportPreview,
  "configImport.apply": parseConfigImportApply,
  "sessionImport.preview": parseSessionImportPreview,
  "sessionImport.apply": parseSessionImportApply,
  ...IM_UPDATER_INTENT_PARSERS,
} as const;
