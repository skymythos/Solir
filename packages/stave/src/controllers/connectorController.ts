import {
  ClefOp,
  ConnectorPairExchangeRequestSchema,
  ConnectorSaveDirectoriesRequestSchema,
  ConnectorSnapshotSchema,
  ConnectorSwitchClusterRequestSchema,
  ConnectorUnpairRequestSchema,
  type ConnectorDirectorySummary,
  type ExecutionEnvironmentName,
} from "@solir/protocol";
import { mapConnectorSnapshot } from "../clef/connectorMappers";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { activeConnectorCluster } from "../state/connectorSelectors";
import { createConnectorMaterialsHandlers } from "./connectorMaterialsController";
import { createConnectorRemoteHandlers } from "./connectorRemoteController";
import { applyConnectorState, resolveTargetCluster } from "./connectorSendHelper";
import { runWithErrorToast, type ControllerContext } from "./types";

type ConnectorHandlers = Pick<
  ParsedIntentRegistry,
  | "connector.pair"
  | "connector.switchCluster"
  | "connector.unpair"
  | "connector.saveDirectories"
  | "connector.pickDirectory"
  | "connector.removeDirectory"
  | "connector.refreshRemote"
  | "connector.setTargetEnv"
  | "connector.setSidebarFilter"
  | "connector.setQuickPairModal"
  | "connector.startOppositeEnvSession"
  | "connector.scanMaterials"
  | "connector.pushMaterials"
  | "connector.exportMaterialsZip"
  | "connector.setBrowserMode"
  | "connector.openDeepLink"
  | "connector.clearDeepLinkPrefill"
  | "remote.projectCreate"
  | "remote.threadCreate"
>;

function resolveUnpairTargetEnv(
  profilesCount: number,
  prevEnv: ExecutionEnvironmentName
): ExecutionEnvironmentName {
  if (profilesCount === 0 && prevEnv === "remote") return "local";
  return prevEnv;
}

async function handlePair(
  ctx: ControllerContext,
  intent: Parameters<ConnectorHandlers["connector.pair"]>[0]
): Promise<void> {
  ctx.store.setState({ connectorPairingBusy: true, connectorRemoteError: null });
  try {
    await runWithErrorToast(ctx, "Failed to pair connector", async () => {
      const pb = await ctx.clef.call({
        op: ClefOp.CONNECTOR_PAIR_EXCHANGE,
        reqSchema: ConnectorPairExchangeRequestSchema,
        reqInit: {
          endpointUrl: intent.endpointUrl,
          label: intent.label ?? "",
          pairingCode: intent.pairingCode,
          deviceName: intent.deviceName ?? "",
        },
        resSchema: ConnectorSnapshotSchema,
      });
      const snap = mapConnectorSnapshot(pb);
      ctx.store.setState({
        connector: snap,
        composerTargetEnv: "remote",
        composerTargetClusterId: snap.activeClusterId,
        quickPairModalOpen: false,
      });
      ctx.showToast("Connector paired");
    });
  } finally {
    ctx.store.setState({ connectorPairingBusy: false });
  }
}

async function handleSwitchCluster(
  ctx: ControllerContext,
  intent: Parameters<ConnectorHandlers["connector.switchCluster"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to switch cluster", async () => {
    const pb = await ctx.clef.call({
      op: ClefOp.CONNECTOR_CLUSTER_SWITCH,
      reqSchema: ConnectorSwitchClusterRequestSchema,
      reqInit: { clusterId: intent.clusterId },
      resSchema: ConnectorSnapshotSchema,
    });
    const snap = mapConnectorSnapshot(pb);
    applyConnectorState(ctx, snap);
    ctx.store.setState({
      composerTargetEnv: "remote",
      composerTargetClusterId: snap.activeClusterId,
    });
  });
}

async function handleUnpair(
  ctx: ControllerContext,
  intent: Parameters<ConnectorHandlers["connector.unpair"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to unpair connector", async () => {
    const target = resolveTargetCluster(ctx.store.getState(), intent.clusterId);
    const pb = await ctx.clef.call({
      op: ClefOp.CONNECTOR_UNPAIR,
      reqSchema: ConnectorUnpairRequestSchema,
      reqInit: { clusterId: target },
      resSchema: ConnectorSnapshotSchema,
    });
    const snap = mapConnectorSnapshot(pb);
    ctx.store.setState((s) => ({
      connector: snap,
      composerTargetClusterId: snap.activeClusterId,
      composerTargetEnv: resolveUnpairTargetEnv(snap.profiles.length, s.composerTargetEnv),
    }));
    ctx.showToast("Connector unpaired");
  });
}

async function saveDirectoriesRpc(
  ctx: ControllerContext,
  clusterId: string,
  expectedRevision: number,
  directories: readonly ConnectorDirectorySummary[]
): Promise<void> {
  const pb = await ctx.clef.call({
    op: ClefOp.CONNECTOR_DIRECTORIES_SAVE,
    reqSchema: ConnectorSaveDirectoriesRequestSchema,
    reqInit: {
      clusterId,
      expectedRevision: BigInt(expectedRevision),
      directories: directories.map((d) => ({
        id: d.id,
        path: d.path,
        label: d.label,
        branch: d.branch ?? "",
      })),
    },
    resSchema: ConnectorSnapshotSchema,
  });
  applyConnectorState(ctx, mapConnectorSnapshot(pb));
}

async function handlePickDirectory(
  ctx: ControllerContext,
  intent: Parameters<ConnectorHandlers["connector.pickDirectory"]>[0]
): Promise<void> {
  if (!ctx.store.getState().capabilities.supportsFilePicker || !ctx.native.desktop.file) {
    ctx.showToast("Directory picker is only available in the Desktop app");
    return;
  }
  const filePicker = ctx.native.desktop.file;
  await runWithErrorToast(ctx, "Failed to authorize directory", async () => {
    const picked = await filePicker.pickDirectory();
    if (!picked) return;
    const state = ctx.store.getState();
    const cluster = activeConnectorCluster(state);
    const clusterId = resolveTargetCluster(state, intent.clusterId);
    const current = cluster?.directories ?? [];
    if (current.some((d) => d.path === picked)) return;
    const parts = picked.split(/[\\/]/).filter(Boolean);
    const nextDirs: readonly ConnectorDirectorySummary[] = [
      ...current,
      { id: "", path: picked, label: parts[parts.length - 1] ?? picked },
    ];
    await saveDirectoriesRpc(ctx, clusterId, cluster?.revision ?? 0, nextDirs);
    ctx.showToast(`Authorized ${picked}`);
  });
}

async function handleRemoveDirectory(
  ctx: ControllerContext,
  intent: Parameters<ConnectorHandlers["connector.removeDirectory"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to remove directory", async () => {
    const state = ctx.store.getState();
    const cluster = activeConnectorCluster(state);
    if (!cluster) return;
    const clusterId = resolveTargetCluster(state, intent.clusterId);
    const nextDirs = cluster.directories.filter(
      (d) => d.id !== intent.directoryId && d.path !== intent.directoryId
    );
    await saveDirectoriesRpc(ctx, clusterId, cluster.revision, nextDirs);
  });
}

export function createConnectorHandlers(ctx: ControllerContext): ConnectorHandlers {
  return {
    "connector.pair": (i) => handlePair(ctx, i),
    "connector.switchCluster": (i) => handleSwitchCluster(ctx, i),
    "connector.unpair": (i) => handleUnpair(ctx, i),
    "connector.saveDirectories": (i) =>
      runWithErrorToast(ctx, "Failed to save directories", async () => {
        const state = ctx.store.getState();
        const cluster = activeConnectorCluster(state);
        const clusterId = resolveTargetCluster(state, i.clusterId);
        await saveDirectoriesRpc(ctx, clusterId, cluster?.revision ?? 0, i.directories);
      }),
    "connector.pickDirectory": (i) => handlePickDirectory(ctx, i),
    "connector.removeDirectory": (i) => handleRemoveDirectory(ctx, i),
    "connector.setTargetEnv": (i) => {
      ctx.store.setState((s) => ({
        composerTargetEnv: i.env,
        composerTargetClusterId: i.clusterId ?? s.composerTargetClusterId,
        composerTargetSshHostId: i.sshHostId ?? s.composerTargetSshHostId,
      }));
    },
    "connector.setSidebarFilter": (i) => ctx.store.setState({ sidebarEnvFilter: i.filter }),
    "connector.setQuickPairModal": (i) => ctx.store.setState({ quickPairModalOpen: i.open }),
    ...createConnectorRemoteHandlers(ctx),
    ...createConnectorMaterialsHandlers(ctx),
  };
}
