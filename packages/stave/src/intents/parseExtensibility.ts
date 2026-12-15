import type { ConfigImportSourceName } from "@solir/protocol";
import { EXTENSIBILITY_RUNTIME_INTENT_PARSERS } from "./parseExtensibilityRuntime";
import { IM_UPDATER_INTENT_PARSERS } from "./parseImUpdater";
import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const DEFAULT_AUTOMATION_HISTORY_LIMIT = 50;

const CONFIG_IMPORT_SOURCES: ReadonlySet<string> = new Set<ConfigImportSourceName>([
  "claude",
  "codex",
  "antigravity",
  "desktop",
]);

function normalizeUniqueIds(raw: readonly string[]): readonly NonEmptyTrimmedString[] {
  const seen = new Set<string>();
  const out: NonEmptyTrimmedString[] = [];
  for (const item of raw) {
    const trimmed = parseNonEmptyTrimmed(item);
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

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
  let limit = DEFAULT_AUTOMATION_HISTORY_LIMIT;
  if (intent.limit !== undefined) {
    if (!Number.isInteger(intent.limit) || intent.limit <= 0) {
      return { ok: false };
    }
    limit = intent.limit;
  }
  return {
    ok: true,
    intent: {
      kind: "automation.refreshHistory",
      automationId: parseOptionalNonEmptyTrimmed(intent.automationId),
      limit,
    },
  };
}

function parsePluginsInstall(intent: IntentByKind<"plugins.install">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  const consentFingerprint = parseNonEmptyTrimmed(intent.consentFingerprint);
  if (!pluginId || !consentFingerprint) {
    return { ok: false, toast: "Plugin ID and consent fingerprint are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "plugins.install",
      pluginId,
      consentFingerprint,
      ...parseOptionalPluginSignedFields(intent),
    },
  };
}

function parsePluginsUpdate(intent: IntentByKind<"plugins.update">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  const consentFingerprint = parseNonEmptyTrimmed(intent.consentFingerprint);
  if (!pluginId || !consentFingerprint) {
    return { ok: false, toast: "Plugin ID and consent fingerprint are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "plugins.update",
      pluginId,
      consentFingerprint,
      reconsentApproved: Boolean(intent.reconsentApproved),
      ...parseOptionalPluginSignedFields(intent),
    },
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

function parsePluginsRunAction(intent: IntentByKind<"plugins.runAction">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  const panelId = parseNonEmptyTrimmed(intent.panelId);
  const action = parseNonEmptyTrimmed(intent.action);
  if (!pluginId || !panelId || !action) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "plugins.runAction",
      pluginId,
      panelId,
      action,
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
      payloadJson: parseOptionalNonEmptyTrimmed(intent.payloadJson),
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
  const candidateIds = normalizeUniqueIds(intent.candidateIds);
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
    sources = normalizeUniqueIds(intent.sources);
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
  const candidateIds = normalizeUniqueIds(intent.candidateIds);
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
  "plugins.install": parsePluginsInstall,
  "plugins.update": parsePluginsUpdate,
  "plugins.toggle": parsePluginsToggle,
  "plugins.remove": parsePluginsRemove,
  ...EXTENSIBILITY_RUNTIME_INTENT_PARSERS,
  "plugins.runAction": parsePluginsRunAction,
  "configImport.preview": parseConfigImportPreview,
  "configImport.apply": parseConfigImportApply,
  "sessionImport.preview": parseSessionImportPreview,
  "sessionImport.apply": parseSessionImportApply,
  ...IM_UPDATER_INTENT_PARSERS,
} as const;
