import type {
  ConnectorDeepLinkPrefill,
  ConnectorMaterialsExportReceipt,
  ConnectorMaterialsPushReceipt,
  ConnectorMaterialsScanSummary,
} from "@solir/protocol";

export interface StaveConnectorExtrasState {
  readonly connectorMaterialsScan: ConnectorMaterialsScanSummary | null;
  readonly connectorMaterialsBusy: boolean;
  readonly connectorMaterialsPushReceipt: ConnectorMaterialsPushReceipt | null;
  readonly connectorMaterialsExportReceipt: ConnectorMaterialsExportReceipt | null;
  readonly connectorDeepLinkPrefill: ConnectorDeepLinkPrefill | null;
}

export const INITIAL_CONNECTOR_EXTRAS_STATE: StaveConnectorExtrasState = {
  connectorMaterialsScan: null,
  connectorMaterialsBusy: false,
  connectorMaterialsPushReceipt: null,
  connectorMaterialsExportReceipt: null,
  connectorDeepLinkPrefill: null,
};
