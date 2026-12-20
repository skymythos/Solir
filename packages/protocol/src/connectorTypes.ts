export type ExecutionEnvironmentName = "local" | "remote" | "ssh";

export type ConnectorBrowserModeName = "isolated" | "attach";

export interface ConnectorCapabilitiesSummary {
  readonly browserMode: ConnectorBrowserModeName;
  readonly desktopVscodeAvailable: boolean;
}

export type ConnectorConnectionStateName =
  | "unpaired"
  | "connecting"
  | "online"
  | "offline"
  | "disabled_workstation"
  | "auth_error";

export interface ConnectorDirectorySummary {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly branch?: string;
}

export interface ConnectorClusterProfileSummary {
  readonly clusterId: string;
  readonly label: string;
  readonly endpointUrl: string;
  readonly paired: boolean;
  readonly state: ConnectorConnectionStateName;
  readonly deviceId?: string;
  readonly deviceName?: string;
  readonly workspaceId?: string;
  readonly userDisplayName?: string;
  readonly userEmail?: string;
  readonly revision: number;
  readonly lastSeenUnixMs: number;
  readonly statusReason?: string;
  readonly directories: readonly ConnectorDirectorySummary[];
  readonly capabilities?: ConnectorCapabilitiesSummary;
}

export interface ConnectorSnapshotSummary {
  readonly activeClusterId: string;
  readonly profiles: readonly ConnectorClusterProfileSummary[];
}

export type ConnectorMaterialKind = "instructions" | "skill" | "mcp" | "session";

export interface ConnectorMaterialItemSummary {
  readonly id: string;
  readonly kind: ConnectorMaterialKind;
  readonly source: string;
  readonly scope: string;
  readonly name: string;
  readonly projectName?: string;
  readonly projectPath?: string;
  readonly preview: string;
  readonly scrubbedKeys: readonly string[];
  readonly sizeBytes: number;
  readonly selectedByDefault: boolean;
}

export interface ConnectorMaterialsScanSummary {
  readonly discoveryGranted: boolean;
  readonly items: readonly ConnectorMaterialItemSummary[];
  readonly warnings: readonly string[];
  readonly totalScrubbedKeys: number;
}

export interface ConnectorMaterialsPushReceipt {
  readonly stagingId: string;
  readonly deviceName: string;
  readonly itemCount: number;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly confirmUrl: string;
  readonly warnings: readonly string[];
}

export interface ConnectorMaterialsExportReceipt {
  readonly filePath: string;
  readonly itemCount: number;
  readonly sizeBytes: number;
  readonly warnings: readonly string[];
}

export interface ConnectorDeepLinkPrefill {
  readonly endpointUrl: string;
  readonly pairingCode: string;
  readonly label: string;
  readonly receivedAtMs: number;
}
