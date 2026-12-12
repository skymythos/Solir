import {
  ClefOp,
  ConfigImportApplyRequestSchema,
  ConfigImportApplyResponseSchema,
  ConfigImportPreviewRequestSchema,
  ConfigImportPreviewResponseSchema,
  PluginEntrySchema,
  PluginInstallRequestSchema,
  PluginRemoveRequestSchema,
  PluginRemoveResponseSchema,
  PluginsListRequestSchema,
  PluginsListResponseSchema,
  PluginToggleRequestSchema,
  PluginUpdateRequestSchema,
  type ConfigImportPreviewSummary,
  type PluginEntryItem,
} from "@solir/protocol";
import {
  mapConfigImportApply,
  mapConfigImportPreview,
  mapPluginEntry,
} from "../clef/extensibilityMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";

export type ExtensibilityPluginHandlers = Pick<
  ParsedIntentRegistry,
  | "plugins.refresh"
  | "plugins.install"
  | "plugins.update"
  | "plugins.toggle"
  | "plugins.remove"
  | "configImport.preview"
  | "configImport.apply"
>;

export async function runWithExtensibilityLoading(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ extensibilityLoading: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ extensibilityLoading: false });
  }
}

function upsertPluginEntry(
  list: readonly PluginEntryItem[],
  entry: PluginEntryItem
): readonly PluginEntryItem[] {
  const idx = list.findIndex((item) => item.id === entry.id);
  if (idx === -1) return [...list, entry];
  return list.map((item, i) => {
    if (i === idx) return entry;
    return item;
  });
}

function markPreviewImported(
  preview: ConfigImportPreviewSummary | null,
  importedIds: readonly string[]
): ConfigImportPreviewSummary | null {
  if (!preview || importedIds.length === 0) return preview;
  const importedSet = new Set(importedIds);
  return {
    ...preview,
    candidates: preview.candidates.map((candidate) => {
      if (importedSet.has(candidate.id)) return { ...candidate, alreadyImported: true };
      return candidate;
    }),
  };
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
    const res = await ctx.clef.call({
      op: ClefOp.PLUGINS_LIST,
      reqSchema: PluginsListRequestSchema,
      reqInit: {},
      resSchema: PluginsListResponseSchema,
    });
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
    ctx.store.setState((s) => ({ plugins: upsertPluginEntry(s.plugins, entry) }));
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
    ctx.store.setState((s) => ({ plugins: upsertPluginEntry(s.plugins, entry) }));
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
    ctx.store.setState((s) => ({ plugins: upsertPluginEntry(s.plugins, entry) }));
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
    }));
    ctx.showToast("Plugin removed");
  });
}

async function handleConfigImportPreview(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"configImport.preview">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to preview config import", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.CONFIG_IMPORT_PREVIEW,
      reqSchema: ConfigImportPreviewRequestSchema,
      reqInit: { sources: [...(intent.sources ?? [])] },
      resSchema: ConfigImportPreviewResponseSchema,
    });
    ctx.store.setState({ configImportPreview: mapConfigImportPreview(res) });
  });
}

async function handleConfigImportApply(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"configImport.apply">
): Promise<void> {
  await runWithExtensibilityLoading(ctx, "Failed to apply config import", async () => {
    const summary = mapConfigImportApply(
      await ctx.clef.call({
        op: ClefOp.CONFIG_IMPORT_APPLY,
        reqSchema: ConfigImportApplyRequestSchema,
        reqInit: {
          candidateIds: [...intent.candidateIds],
          targetProjectId: intent.targetProjectId ?? "",
        },
        resSchema: ConfigImportApplyResponseSchema,
      })
    );
    ctx.store.setState((s) => ({
      configImportLastApply: summary,
      configImportPreview: markPreviewImported(s.configImportPreview, summary.importedIds),
    }));
    ctx.showToast(`Imported ${summary.importedCount} configuration item(s)`);
  });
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
    "configImport.preview": (intent) => handleConfigImportPreview(ctx, intent),
    "configImport.apply": (intent) => handleConfigImportApply(ctx, intent),
  };
}
