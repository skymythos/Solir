import {
  ClefOp,
  ImChannelDeleteRequestSchema,
  ImChannelDeleteResponseSchema,
  ImChannelEntrySchema,
  ImChannelsListResponseSchema,
  ImChannelToggleRequestSchema,
  ImChannelUpsertRequestSchema,
  PluginsListRequestSchema,
  UpdaterCheckRequestSchema,
  UpdaterStageRequestSchema,
  UpdaterStageResponseSchema,
  UpdaterStatusResponseSchema,
  type ImChannelSummary,
  type UpdaterStatusSummary,
} from "@solir/protocol";
import { mapImChannel, mapUpdaterStatus } from "../clef/extensibilityMappers";
import { imChannelSecretKey, type ParsedIntentByKind, type ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, showErrorToast, type ControllerContext } from "./types";

export type ExtensibilityImUpdaterHandlers = Pick<
  ParsedIntentRegistry,
  | "im.channelsList"
  | "im.channelUpsert"
  | "im.channelToggle"
  | "im.channelDelete"
  | "updater.check"
  | "updater.stage"
>;

function upsertImChannel(
  list: readonly ImChannelSummary[],
  entry: ImChannelSummary
): readonly ImChannelSummary[] {
  const idx = list.findIndex((item) => item.id === entry.id);
  if (idx === -1) return [...list, entry];
  return list.map((item, i) => {
    if (i === idx) return entry;
    return item;
  });
}

async function runWithImLoading(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ imChannelsLoading: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ imChannelsLoading: false });
  }
}

async function runWithUpdaterBusy(
  ctx: ControllerContext,
  fallback: string,
  task: () => Promise<void>
): Promise<void> {
  ctx.store.setState({ updaterBusy: true });
  try {
    await runWithErrorToast(ctx, fallback, task);
  } finally {
    ctx.store.setState({ updaterBusy: false });
  }
}

async function deleteImChannelCredential(ctx: ControllerContext, channelId: string): Promise<void> {
  const key = imChannelSecretKey(channelId);
  try {
    await ctx.native.secureStorage.deleteSecret(key);
    ctx.store.setState((s) => ({
      configuredSecrets: { ...s.configuredSecrets, [key]: false },
    }));
  } catch (err) {
    showErrorToast(ctx, err, "Failed to remove IM channel credential from OS Keychain");
  }
}

async function handleImChannelsList(ctx: ControllerContext): Promise<void> {
  await runWithImLoading(ctx, "Failed to load IM channels", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.IM_CHANNELS_LIST,
      reqSchema: PluginsListRequestSchema,
      reqInit: {},
      resSchema: ImChannelsListResponseSchema,
    });
    ctx.store.setState({ imChannels: res.channels.map(mapImChannel) });
  });
}

async function handleImChannelUpsert(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"im.channelUpsert">
): Promise<void> {
  await runWithImLoading(ctx, "Failed to save IM channel", async () => {
    const entry = mapImChannel(
      await ctx.clef.call({
        op: ClefOp.IM_CHANNEL_UPSERT,
        reqSchema: ImChannelUpsertRequestSchema,
        reqInit: {
          id: intent.id ?? "",
          provider: intent.provider,
          displayName: intent.displayName,
          appId: intent.appId,
          defaultChatId: intent.defaultChatId ?? "",
          defaultProjectId: intent.defaultProjectId ?? "",
          locale: intent.locale ?? "",
          enabled: intent.enabled,
          allowNonRedlineApproval: intent.allowNonRedlineApproval,
          credentialKeyRef: intent.credentialKeyRef ?? "",
        },
        resSchema: ImChannelEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ imChannels: upsertImChannel(s.imChannels, entry) }));
    ctx.showToast(`Saved IM channel "${entry.displayName || entry.provider}"`);
  });
}

async function handleImChannelToggle(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"im.channelToggle">
): Promise<void> {
  await runWithImLoading(ctx, "Failed to update IM channel", async () => {
    const entry = mapImChannel(
      await ctx.clef.call({
        op: ClefOp.IM_CHANNEL_TOGGLE,
        reqSchema: ImChannelToggleRequestSchema,
        reqInit: { id: intent.id, enabled: intent.enabled },
        resSchema: ImChannelEntrySchema,
      })
    );
    ctx.store.setState((s) => ({ imChannels: upsertImChannel(s.imChannels, entry) }));
    if (entry.enabled) {
      ctx.showToast(`Enabled IM channel "${entry.displayName || entry.provider}"`);
      return;
    }
    ctx.showToast(`Disabled IM channel "${entry.displayName || entry.provider}"`);
  });
}

async function handleImChannelDelete(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"im.channelDelete">
): Promise<void> {
  let removedId: string | null = null;
  await runWithImLoading(ctx, "Failed to delete IM channel", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.IM_CHANNEL_DELETE,
      reqSchema: ImChannelDeleteRequestSchema,
      reqInit: { id: intent.id },
      resSchema: ImChannelDeleteResponseSchema,
    });
    if (!res.deleted) return;
    removedId = res.id || intent.id;
    ctx.store.setState((s) => ({
      imChannels: s.imChannels.filter((item) => item.id !== removedId),
    }));
    ctx.showToast("IM channel removed");
  });
  if (removedId) {
    await deleteImChannelCredential(ctx, removedId);
  }
}

async function handleUpdaterCheck(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"updater.check">
): Promise<void> {
  await runWithUpdaterBusy(ctx, "Failed to check signed updates", async () => {
    const status = mapUpdaterStatus(
      await ctx.clef.call({
        op: ClefOp.UPDATER_CHECK,
        reqSchema: UpdaterCheckRequestSchema,
        reqInit: {
          manifestJson: intent.manifestJson ?? "",
          channel: intent.channel ?? "",
        },
        resSchema: UpdaterStatusResponseSchema,
      })
    );
    ctx.store.setState({ updaterStatus: status });
    if (status.updateAvailable) {
      ctx.showToast(`Signed update ${status.latestVersion} available`);
      return;
    }
    ctx.showToast("Solir is up to date");
  });
}

const EMPTY_UPDATER_STATUS: UpdaterStatusSummary = {
  currentVersion: "",
  latestVersion: "",
  updateAvailable: false,
  verifiedDualPqc: false,
  status: "idle",
};

function mergeStagedUpdaterStatus(
  prev: UpdaterStatusSummary | null,
  res: {
    readonly staged: boolean;
    readonly version: string;
    readonly stageDir: string;
    readonly detail: string;
  }
): UpdaterStatusSummary {
  const base = prev ?? EMPTY_UPDATER_STATUS;
  const detail = res.detail || base.detail;
  if (!res.staged) {
    return { ...base, status: "error", detail };
  }
  const version = res.version || base.stagedVersion || base.latestVersion;
  return {
    ...base,
    latestVersion: base.latestVersion || version,
    updateAvailable: true,
    verifiedDualPqc: true,
    stagedVersion: version || undefined,
    stageDir: res.stageDir || undefined,
    status: "staged",
    detail,
  };
}

async function handleUpdaterStage(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"updater.stage">
): Promise<void> {
  await runWithUpdaterBusy(ctx, "Failed to stage signed update", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.UPDATER_STAGE,
      reqSchema: UpdaterStageRequestSchema,
      reqInit: {
        manifestJson: intent.manifestJson,
        bundlePath: intent.bundlePath,
        ed25519SigHex: intent.ed25519SigHex ?? "",
        mlDsa87SigHex: intent.mlDsa87SigHex ?? "",
        ed25519PubHex: intent.ed25519PubHex ?? "",
        mlDsa87PubHex: intent.mlDsa87PubHex ?? "",
      },
      resSchema: UpdaterStageResponseSchema,
    });
    ctx.store.setState((s) => ({
      updaterStatus: mergeStagedUpdaterStatus(s.updaterStatus, res),
    }));
    if (res.staged) {
      ctx.showToast(`Staged signed update ${res.version}`);
      return;
    }
    ctx.showToast(res.detail || "Failed to stage signed update");
  });
}

export function createExtensibilityImUpdaterHandlers(
  ctx: ControllerContext
): ExtensibilityImUpdaterHandlers {
  return {
    "im.channelsList": () => handleImChannelsList(ctx),
    "im.channelUpsert": (intent) => handleImChannelUpsert(ctx, intent),
    "im.channelToggle": (intent) => handleImChannelToggle(ctx, intent),
    "im.channelDelete": (intent) => handleImChannelDelete(ctx, intent),
    "updater.check": (intent) => handleUpdaterCheck(ctx, intent),
    "updater.stage": (intent) => handleUpdaterStage(ctx, intent),
  };
}
