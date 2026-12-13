import {
  PbConnectorConnectionState,
  PbExecutionEnvironment,
  type ConnectorClusterProfile,
  type ConnectorClusterProfileSummary,
  type ConnectorConnectionStateName,
  type ConnectorSnapshot,
  type ConnectorSnapshotSummary,
  type ExecutionEnvironmentName,
  type Project,
  type Session,
  type WorkspaceProject,
} from "@solir/protocol";

const CONNECTOR_STATE_MAP: Readonly<Record<number, ConnectorConnectionStateName>> = {
  [PbConnectorConnectionState.UNPAIRED]: "unpaired",
  [PbConnectorConnectionState.CONNECTING]: "connecting",
  [PbConnectorConnectionState.ONLINE]: "online",
  [PbConnectorConnectionState.OFFLINE]: "offline",
  [PbConnectorConnectionState.DISABLED_WORKSTATION]: "disabled_workstation",
  [PbConnectorConnectionState.AUTH_ERROR]: "auth_error",
};

export function mapExecutionEnv(raw: number): ExecutionEnvironmentName {
  if (raw === PbExecutionEnvironment.REMOTE) return "remote";
  return "local";
}

export function mapSessionRemoteFields(pb: Session) {
  return {
    executionEnv: mapExecutionEnv(pb.executionEnv),
    clusterId: pb.clusterId || undefined,
    remoteWorkspaceId: pb.remoteWorkspaceId || undefined,
    remoteProjectRole: pb.remoteProjectRole || undefined,
    source: pb.source || undefined,
    returnRoutePluginId: pb.returnRoutePluginId || undefined,
    returnRouteActive: Boolean(pb.returnRouteActive),
    boundPrUrls: [...pb.boundPrUrls],
    inboxHandledAt: pb.inboxHandledAt || undefined,
  };
}

export function mapProjectRemoteFields(pb: Project) {
  let boundDirectoryIds: readonly string[] | undefined;
  if (pb.boundDirectoryIds.length > 0) {
    boundDirectoryIds = [...pb.boundDirectoryIds];
  }
  return {
    executionEnv: mapExecutionEnv(pb.executionEnv),
    clusterId: pb.clusterId || undefined,
    remoteWorkspaceId: pb.remoteWorkspaceId || undefined,
    boundDirectoryIds,
  };
}

function resolveProjectDirs(pb: Project): readonly string[] {
  if (pb.dirs.length > 0) return [...pb.dirs];
  if (pb.dir) return [pb.dir];
  return [];
}

export function mapProject(pb: Project): WorkspaceProject {
  const dirs = resolveProjectDirs(pb);
  return {
    id: pb.id,
    name: pb.name,
    dir: pb.dir || dirs[0] || "",
    dirs,
    branch: pb.branch,
    coordinatorCli: pb.coordinatorTool || "claude",
    isGitRepo: pb.isGitRepo,
    archived: pb.archived,
    mainSessionId: pb.mainSessionId || undefined,
    ...mapProjectRemoteFields(pb),
  };
}

function mapConnectorProfile(pb: ConnectorClusterProfile): ConnectorClusterProfileSummary {
  return {
    clusterId: pb.clusterId,
    label: pb.label,
    endpointUrl: pb.endpointUrl,
    paired: pb.paired,
    state: CONNECTOR_STATE_MAP[pb.state] ?? "offline",
    deviceId: pb.deviceId || undefined,
    deviceName: pb.deviceName || undefined,
    workspaceId: pb.workspaceId || undefined,
    userDisplayName: pb.userDisplayName || undefined,
    userEmail: pb.userEmail || undefined,
    revision: Number(pb.revision),
    lastSeenUnixMs: Number(pb.lastSeenUnixMs),
    statusReason: pb.statusReason || undefined,
    directories: pb.directories.map((d) => ({
      id: d.id,
      path: d.path,
      label: d.label,
      branch: d.branch || undefined,
    })),
  };
}

export function mapConnectorSnapshot(pb?: ConnectorSnapshot): ConnectorSnapshotSummary {
  if (!pb) {
    return { activeClusterId: "", profiles: [] };
  }
  return {
    activeClusterId: pb.activeClusterId,
    profiles: pb.profiles.map(mapConnectorProfile),
  };
}
