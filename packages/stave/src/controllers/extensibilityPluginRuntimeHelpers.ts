import { upsertById } from "../types/entries";
import {
  ClefOp,
  PluginActionRequestSchema,
  PluginActionResponseSchema,
  PluginConfigureRequestSchema,
  PluginEntrySchema,
  PluginReconnectRequestSchema,
  PluginTestConnectionRequestSchema,
  PluginTestConnectionResponseSchema,
} from "@solir/protocol";
import {
  mapPluginActionResult,
  mapPluginEntry,
  mapPluginTestConnectionResult,
} from "../clef/extensibilityMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithExtensibilityLoading } from "./extensibilityShared";
import { saveSecret } from "./secretsController";
import type { ControllerContext } from "./types";

type ExtensibilityPluginRuntimeHandlers = Pick<
  ParsedIntentRegistry,
  "plugins.configure" | "plugins.testConnection" | "plugins.reconnect" | "plugins.action"
>;

async function savePluginSecrets(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.configure">
) {
  const plugin = ctx.store.getState().plugins.find((entry) => entry.id === intent.pluginId);
  const fields = plugin?.configSchema.filter((field) => field.kind === "secret") ?? [];
  if (fields.some((field) => Object.hasOwn(intent.configValues, field.key)))
    throw new Error("Plugin credentials require secure storage");
  for (const [key, draft] of Object.entries(intent.secretDrafts ?? {})) {
    if (!draft.trim()) continue;
    const ref = fields.find((field) => field.key === key)?.keychainRef;
    if (!ref) throw new Error("Invalid plugin credential reference");
    await saveSecret(ctx, ref, draft);
  }
}

async function handlePluginsConfigure(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.configure">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to save plugin configuration", async () => {
    await savePluginSecrets(ctx, intent);
    const entry = mapPluginEntry(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_CONFIGURE,
        reqSchema: PluginConfigureRequestSchema,
        reqInit: {
          pluginId: intent.pluginId,
          configValues: { ...intent.configValues },
        },
        resSchema: PluginEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ plugins: upsertById(s.plugins, entry) }));
    ctx.showToast(`Saved configuration for "${entry.name || entry.id}"`);
  });
}

async function handlePluginsTestConnection(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.testConnection">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to test plugin connection", async () => {
    const result = mapPluginTestConnectionResult(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_TEST_CONNECTION,
        reqSchema: PluginTestConnectionRequestSchema,
        reqInit: { pluginId: intent.pluginId },
        resSchema: PluginTestConnectionResponseSchema,
      })
    );
    const id = result.pluginId || intent.pluginId;
    ctx.store.setState((s) => ({
      pluginTestResults: { ...s.pluginTestResults, [id]: result },
    }));
    if (result.ok) {
      ctx.showToast(result.message || "Plugin connection verified");
      return;
    }
    ctx.showToast(result.message || "Plugin connection failed");
  });
}

async function handlePluginsReconnect(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.reconnect">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to reconnect plugin", async () => {
    const entry = mapPluginEntry(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_RECONNECT,
        reqSchema: PluginReconnectRequestSchema,
        reqInit: { pluginId: intent.pluginId },
        resSchema: PluginEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ plugins: upsertById(s.plugins, entry) }));
    ctx.showToast(`Reconnected "${entry.name || entry.id}"`);
  });
}

async function handlePluginsAction(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.action">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to run plugin action", async () => {
    const result = mapPluginActionResult(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_ACTION,
        reqSchema: PluginActionRequestSchema,
        reqInit: {
          pluginId: intent.pluginId,
          panelId: intent.panelId,
          action: intent.action,
          payloadJson: intent.payloadJson ?? "",
        },
        resSchema: PluginActionResponseSchema,
      })
    );
    ctx.store.setState({ pluginLastActionResult: result });
    if (result.message) {
      ctx.showToast(result.message);
    }
  });
}

export function createExtensibilityPluginRuntimeHandlers(
  ctx: ControllerContext
): ExtensibilityPluginRuntimeHandlers {
  return {
    "plugins.configure": (intent) => handlePluginsConfigure(ctx, intent),
    "plugins.testConnection": (intent) => handlePluginsTestConnection(ctx, intent),
    "plugins.reconnect": (intent) => handlePluginsReconnect(ctx, intent),
    "plugins.action": (intent) => handlePluginsAction(ctx, intent),
  };
}
