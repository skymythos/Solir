import { upsertById } from "../types/entries";
import {
  ClefOp,
  PluginEntrySchema,
  PluginInstallRequestSchema,
  PluginRemoveRequestSchema,
  PluginRemoveResponseSchema,
  PluginRunActionRequestSchema,
  PluginRunActionResponseSchema,
  PluginsListRequestSchema,
  PluginsListResponseSchema,
  PluginToggleRequestSchema,
  PluginUpdateRequestSchema,
  type PluginActionResultSummary,
} from "@solir/protocol";
import { mapPluginEntry, mapPluginRunActionResult } from "../clef/extensibilityMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { pluginActionBusyKeyOf, pluginPanelResultKey } from "../state/extensibilityState";
import { handleConfigImportApply, handleConfigImportPreview } from "./extensibilityImportHelpers";
import { createExtensibilityPluginRuntimeHandlers } from "./extensibilityPluginRuntimeHelpers";
import { runWithExtensibilityLoading } from "./extensibilityShared";
import { runWithErrorToast, type ControllerContext } from "./types";

type ExtensibilityPluginHandlers = Pick<
  ParsedIntentRegistry,
  | "plugins.refresh"
  | "plugins.install"
  | "plugins.update"
  | "plugins.toggle"
  | "plugins.remove"
  | "plugins.configure"
  | "plugins.testConnection"
  | "plugins.reconnect"
  | "plugins.action"
  | "plugins.runAction"
  | "configImport.preview"
  | "configImport.apply"
>;

function omitPluginActionResults(
  prev: Readonly<Record<string, PluginActionResultSummary>>,
  pluginId: string
): Readonly<Record<string, PluginActionResultSummary>> {
  const prefix = `${pluginId}:`;
  const next: Record<string, PluginActionResultSummary> = {};
  for (const [key, value] of Object.entries(prev)) {
    if (!key.startsWith(prefix)) next[key] = value;
  }
  return next;
}

function buildPluginSignedReq(intent: {
  readonly pluginId: string;
  readonly consentFingerprint: string;
  readonly manifestJson?: string;
  readonly ed25519SigHex?: string;
  readonly mlDsa87SigHex?: string;
  readonly ed25519PubHex?: string;
  readonly mlDsa87PubHex?: string;
}) {
  return {
    pluginId: intent.pluginId,
    manifestJson: intent.manifestJson ?? "",
    ed25519SigHex: intent.ed25519SigHex ?? "",
    mlDsa87SigHex: intent.mlDsa87SigHex ?? "",
    ed25519PubHex: intent.ed25519PubHex ?? "",
    mlDsa87PubHex: intent.mlDsa87PubHex ?? "",
    consentFingerprint: intent.consentFingerprint,
  };
}

async function handlePluginsRefresh(ctx: ControllerContext): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to load plugins", async () => {
    const prior = ctx.store.getState().plugins;
    const res = await ctx.clef.call({
      op: ClefOp.PLUGINS_LIST,
      reqSchema: PluginsListRequestSchema,
      reqInit: {},
      resSchema: PluginsListResponseSchema,
    });
    if (ctx.store.getState().plugins === prior)
      ctx.store.setState({ plugins: res.plugins.map(mapPluginEntry) });
  });
}

async function handlePluginsInstall(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.install">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to install plugin", async () => {
    const entry = mapPluginEntry(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_INSTALL,
        reqSchema: PluginInstallRequestSchema,
        reqInit: buildPluginSignedReq(intent),
        resSchema: PluginEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ plugins: upsertById(s.plugins, entry) }));
    ctx.showToast(`Installed plugin "${entry.name || entry.id}"`);
  });
}

async function handlePluginsUpdate(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.update">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to update plugin", async () => {
    const entry = mapPluginEntry(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_UPDATE,
        reqSchema: PluginUpdateRequestSchema,
        reqInit: {
          ...buildPluginSignedReq(intent),
          reconsentApproved: intent.reconsentApproved,
        },
        resSchema: PluginEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ plugins: upsertById(s.plugins, entry) }));
    ctx.showToast(`Updated plugin "${entry.name || entry.id}"`);
  });
}

async function handlePluginsToggle(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.toggle">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to update plugin state", async () => {
    const entry = mapPluginEntry(
      await ctx.clef.call({
        op: ClefOp.PLUGINS_TOGGLE,
        reqSchema: PluginToggleRequestSchema,
        reqInit: {
          pluginId: intent.pluginId,
          enabled: intent.enabled,
        },
        resSchema: PluginEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ plugins: upsertById(s.plugins, entry) }));
    if (entry.enabled) {
      ctx.showToast(`Enabled plugin "${entry.name || entry.id}"`);
      return;
    }
    ctx.showToast(`Disabled plugin "${entry.name || entry.id}"`);
  });
}

async function handlePluginsRemove(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.remove">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to remove plugin", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PLUGINS_REMOVE,
      reqSchema: PluginRemoveRequestSchema,
      reqInit: { pluginId: intent.pluginId },
      resSchema: PluginRemoveResponseSchema,
    });
    if (!res.removed) return;
    const removedId = res.pluginId || intent.pluginId;
    ctx.store.setState((s) => ({
      plugins: s.plugins.filter((item) => item.id !== removedId),
      pluginActionResults: omitPluginActionResults(s.pluginActionResults, removedId),
    }));
    ctx.showToast("Plugin removed");
  });
}

async function handlePluginsRunAction(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"plugins.runAction">
): Promise<void> {
  const busyKey = pluginActionBusyKeyOf(intent.pluginId, intent.panelId, intent.action);
  ctx.store.setState({ pluginActionBusyKey: busyKey });
  try {
    await runWithErrorToast(ctx, "Failed to run plugin action", async () => {
      const mapped = mapPluginRunActionResult(
        await ctx.clef.call({
          op: ClefOp.PLUGINS_RUN_ACTION,
          reqSchema: PluginRunActionRequestSchema,
          reqInit: {
            pluginId: intent.pluginId,
            panelId: intent.panelId,
            action: intent.action,
            projectId: intent.projectId ?? "",
            args: [],
            payloadJson: intent.payloadJson ?? "",
          },
          resSchema: PluginRunActionResponseSchema,
        })
      );
      const pluginId = mapped.pluginId || intent.pluginId;
      const panelId = mapped.panelId || intent.panelId;
      const action = mapped.action || intent.action;
      const result: PluginActionResultSummary = { ...mapped, pluginId, panelId, action };
      const resultKey = pluginPanelResultKey(pluginId, panelId);
      ctx.store.setState((s) => ({
        pluginActionResults: { ...s.pluginActionResults, [resultKey]: result },
      }));
    });
  } finally {
    if (ctx.store.getState().pluginActionBusyKey === busyKey) {
      ctx.store.setState({ pluginActionBusyKey: null });
    }
  }
}

export function createExtensibilityPluginHandlers(
  ctx: ControllerContext
): ExtensibilityPluginHandlers {
  return {
    "plugins.refresh": () => handlePluginsRefresh(ctx),
    "plugins.install": (intent) => handlePluginsInstall(ctx, intent),
    "plugins.update": (intent) => handlePluginsUpdate(ctx, intent),
    "plugins.toggle": (intent) => handlePluginsToggle(ctx, intent),
    "plugins.remove": (intent) => handlePluginsRemove(ctx, intent),
    ...createExtensibilityPluginRuntimeHandlers(ctx),
    "plugins.runAction": (intent) => handlePluginsRunAction(ctx, intent),
    "configImport.preview": (intent) => handleConfigImportPreview(ctx, intent),
    "configImport.apply": (intent) => handleConfigImportApply(ctx, intent),
  };
}
