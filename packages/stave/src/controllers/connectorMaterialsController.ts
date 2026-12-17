import {
  ClefOp,
  ConnectorMaterialsExportZipRequestSchema,
  ConnectorMaterialsExportZipResponseSchema,
  ConnectorMaterialsPushRequestSchema,
  ConnectorMaterialsPushResponseSchema,
  ConnectorMaterialsScanRequestSchema,
  ConnectorMaterialsScanResponseSchema,
  ConnectorSetBrowserModeRequestSchema,
  ConnectorSnapshotSchema,
} from "@solir/protocol";
import {
  mapConnectorMaterialsExport,
  mapConnectorMaterialsPush,
  mapConnectorMaterialsScan,
  mapConnectorSnapshot,
} from "../clef/connectorMappers";
import type { ParsedIntentRegistry } from "../intents";
import {
  normalizeConnectorEndpointUrl,
  parseConnectorDeepLinkUrl,
} from "../intents/connectorDeepLink";
import { applyConnectorState, resolveTargetCluster } from "./connectorSendHelper";
import { runWithErrorToast, type ControllerContext } from "./types";

type ConnectorMaterialsHandlerKeys =
  | "connector.scanMaterials"
  | "connector.pushMaterials"
  | "connector.exportMaterialsZip"
  | "connector.setBrowserMode"
  | "connector.openDeepLink"
  | "connector.clearDeepLinkPrefill";

type ConnectorMaterialsHandlers = Pick<ParsedIntentRegistry, ConnectorMaterialsHandlerKeys>;

export async function handleScanMaterials(
  ctx: ControllerContext,
  intent: Parameters<ConnectorMaterialsHandlers["connector.scanMaterials"]>[0]
): Promise<void> {
  ctx.store.setState({ connectorMaterialsBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to scan local AI materials", async () => {
      const clusterId = resolveTargetCluster(ctx.store.getState(), intent.clusterId);
      const pb = await ctx.clef.call({
        op: ClefOp.CONNECTOR_MATERIALS_SCAN,
        reqSchema: ConnectorMaterialsScanRequestSchema,
        reqInit: {
          clusterId,
          includeSessions: intent.includeSessions ?? true,
        },
        resSchema: ConnectorMaterialsScanResponseSchema,
      });
      ctx.store.setState({ connectorMaterialsScan: mapConnectorMaterialsScan(pb) });
    });
  } finally {
    ctx.store.setState({ connectorMaterialsBusy: false });
  }
}

async function handlePushMaterials(
  ctx: ControllerContext,
  intent: Parameters<ConnectorMaterialsHandlers["connector.pushMaterials"]>[0]
): Promise<void> {
  if (intent.selectedIds.length === 0) return;
  ctx.store.setState({ connectorMaterialsBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to push materials to Harness staging", async () => {
      const clusterId = resolveTargetCluster(ctx.store.getState(), intent.clusterId);
      const pb = await ctx.clef.call({
        op: ClefOp.CONNECTOR_MATERIALS_PUSH,
        reqSchema: ConnectorMaterialsPushRequestSchema,
        reqInit: {
          clusterId,
          selectedIds: [...intent.selectedIds],
        },
        resSchema: ConnectorMaterialsPushResponseSchema,
      });
      const receipt = mapConnectorMaterialsPush(pb);
      ctx.store.setState({ connectorMaterialsPushReceipt: receipt });
      ctx.showToast(`Staged ${receipt.itemCount} material(s) on ${receipt.deviceName}`);
    });
  } finally {
    ctx.store.setState({ connectorMaterialsBusy: false });
  }
}

async function handleExportMaterialsZip(
  ctx: ControllerContext,
  intent: Parameters<ConnectorMaterialsHandlers["connector.exportMaterialsZip"]>[0]
): Promise<void> {
  if (intent.selectedIds.length === 0) return;
  ctx.store.setState({ connectorMaterialsBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to export scrubbed materials bundle", async () => {
      const clusterId = resolveTargetCluster(ctx.store.getState(), intent.clusterId);
      const pb = await ctx.clef.call({
        op: ClefOp.CONNECTOR_MATERIALS_EXPORT_ZIP,
        reqSchema: ConnectorMaterialsExportZipRequestSchema,
        reqInit: {
          clusterId,
          selectedIds: [...intent.selectedIds],
          destinationPath: intent.destinationPath ?? "",
        },
        resSchema: ConnectorMaterialsExportZipResponseSchema,
      });
      const receipt = mapConnectorMaterialsExport(pb);
      ctx.store.setState({ connectorMaterialsExportReceipt: receipt });
      ctx.showToast(`Exported ${receipt.itemCount} material(s) to ${receipt.filePath}`);
    });
  } finally {
    ctx.store.setState({ connectorMaterialsBusy: false });
  }
}

async function handleSetBrowserMode(
  ctx: ControllerContext,
  intent: Parameters<ConnectorMaterialsHandlers["connector.setBrowserMode"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to update connector browser mode", async () => {
    const clusterId = resolveTargetCluster(ctx.store.getState(), intent.clusterId);
    const pb = await ctx.clef.call({
      op: ClefOp.CONNECTOR_SET_BROWSER_MODE,
      reqSchema: ConnectorSetBrowserModeRequestSchema,
      reqInit: {
        clusterId,
        mode: intent.mode,
      },
      resSchema: ConnectorSnapshotSchema,
    });
    applyConnectorState(ctx, mapConnectorSnapshot(pb));
  });
}

function openConnectorSettingsView(ctx: ControllerContext): void {
  ctx.store.setState({
    activeTab: "settings",
    activeDestination: "settings",
    reviewRailOpen: false,
    settingsDialogOpen: true,
    settingsSection: "connector",
  });
}

async function handleOpenDeepLink(
  ctx: ControllerContext,
  intent: Parameters<ConnectorMaterialsHandlers["connector.openDeepLink"]>[0]
): Promise<void> {
  const parsed = parseConnectorDeepLinkUrl(intent.url);
  if (parsed === null) {
    ctx.showToast("Invalid SkyMythos connector link");
    return;
  }
  openConnectorSettingsView(ctx);
  if (parsed.kind === "pair") {
    ctx.store.setState({
      connectorDeepLinkPrefill: {
        endpointUrl: parsed.endpointUrl,
        pairingCode: parsed.pairingCode,
        label: parsed.label,
        receivedAtMs: Date.now(),
      },
    });
    return;
  }
  const state = ctx.store.getState();
  const matchedCluster = state.connector.profiles.find(
    (p) =>
      normalizeConnectorEndpointUrl(p.endpointUrl) ===
      normalizeConnectorEndpointUrl(parsed.serverUrl)
  );
  await handleScanMaterials(ctx, {
    kind: "connector.scanMaterials",
    clusterId: matchedCluster?.clusterId ?? state.connector.activeClusterId,
    includeSessions: true,
  });
}

export function createConnectorMaterialsHandlers(
  ctx: ControllerContext
): ConnectorMaterialsHandlers {
  return {
    "connector.scanMaterials": (i) => handleScanMaterials(ctx, i),
    "connector.pushMaterials": (i) => handlePushMaterials(ctx, i),
    "connector.exportMaterialsZip": (i) => handleExportMaterialsZip(ctx, i),
    "connector.setBrowserMode": (i) => handleSetBrowserMode(ctx, i),
    "connector.openDeepLink": (i) => handleOpenDeepLink(ctx, i),
    "connector.clearDeepLinkPrefill": () => ctx.store.setState({ connectorDeepLinkPrefill: null }),
  };
}
