export type ExecutionEnvironmentName = "local" | "remote";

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
}

export interface ConnectorSnapshotSummary {
  readonly activeClusterId: string;
  readonly profiles: readonly ConnectorClusterProfileSummary[];
}
