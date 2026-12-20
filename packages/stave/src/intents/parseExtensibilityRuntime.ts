import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

function parsePluginsConfigure(intent: IntentByKind<"plugins.configure">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  if (!pluginId) return { ok: false };
  const normalized: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(intent.configValues)) {
    const key = rawKey.trim();
    if (!key) continue;
    normalized[key] = rawVal.trim();
  }
  return {
    ok: true,
    intent: {
      kind: "plugins.configure",
      pluginId,
      configValues: normalized,
      secretDrafts: intent.secretDrafts,
    },
  };
}

function parsePluginsTestConnection(
  intent: IntentByKind<"plugins.testConnection">
): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  if (!pluginId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "plugins.testConnection",
      pluginId,
    },
  };
}

function parsePluginsReconnect(intent: IntentByKind<"plugins.reconnect">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  if (!pluginId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "plugins.reconnect",
      pluginId,
    },
  };
}

function parsePluginsAction(intent: IntentByKind<"plugins.action">): ParsedIntentResult {
  const pluginId = parseNonEmptyTrimmed(intent.pluginId);
  const panelId = parseNonEmptyTrimmed(intent.panelId);
  const action = parseNonEmptyTrimmed(intent.action);
  if (!pluginId || !panelId || !action) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "plugins.action",
      pluginId,
      panelId,
      action,
      payloadJson: parseOptionalNonEmptyTrimmed(intent.payloadJson),
    },
  };
}

export const EXTENSIBILITY_RUNTIME_INTENT_PARSERS = {
  "plugins.configure": parsePluginsConfigure,
  "plugins.testConnection": parsePluginsTestConnection,
  "plugins.reconnect": parsePluginsReconnect,
  "plugins.action": parsePluginsAction,
} as const;
