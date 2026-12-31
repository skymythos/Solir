import {
  PbConnectorConnectionState,
  PbExecutionEnvironment,
  type ConnectorCapabilities,
  type ConnectorClusterProfile,
  type ConnectorClusterProfileSummary,
  type ConnectorConnectionStateName,
  type ConnectorMaterialItem,
  type ConnectorMaterialItemSummary,
  type ConnectorMaterialKind,
  type ConnectorMaterialsExportReceipt,
  type ConnectorMaterialsExportZipResponse,
  type ConnectorMaterialsPushReceipt,
  type ConnectorMaterialsPushResponse,
  type ConnectorMaterialsScanResponse,
  type ConnectorMaterialsScanSummary,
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

function mapExecutionEnv(raw: number): ExecutionEnvironmentName {
  if (raw === PbExecutionEnvironment.REMOTE) return "remote";
  if (raw === PbExecutionEnvironment.SSH) return "ssh";
  return "local";
}

export function mapSessionRemoteFields(pb: Session) {
  return {
    executionEnv: mapExecutionEnv(pb.executionEnv),
    clusterId: pb.clusterId || undefined,
    sshHostId: pb.sshHostId || undefined,
    remoteWorkspaceId: pb.remoteWorkspaceId || undefined,
    remoteProjectRole: pb.remoteProjectRole || undefined,
    source: pb.source || undefined,
    returnRoutePluginId: pb.returnRoutePluginId || undefined,
    returnRouteActive: Boolean(pb.returnRouteActive),
    boundPrUrls: [...pb.boundPrUrls],
    threadResolution: pb.threadResolution,
    threadPullRequests: [...pb.threadPullRequests],
    inboxHandledAt: pb.inboxHandledAt || undefined,
  };
}

function mapProjectRemoteFields(pb: Project) {
  let boundDirectoryIds: readonly string[] | undefined;
  if (pb.boundDirectoryIds.length > 0) {
    boundDirectoryIds = [...pb.boundDirectoryIds];
  }
  return {
    executionEnv: mapExecutionEnv(pb.executionEnv),
    clusterId: pb.clusterId || undefined,
    sshHostId: pb.sshHostId || undefined,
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

function mapConnectorCapabilities(pb?: ConnectorCapabilities) {
  if (!pb) return undefined;
  let browserMode: "isolated" | "attach" = "isolated";
  if (pb.browserMode === "attach") {
    browserMode = "attach";
  }
  return {
    browserMode,
    desktopVscodeAvailable: Boolean(pb.desktopVscodeAvailable),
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
    capabilities: mapConnectorCapabilities(pb.capabilities),
  };
}

const VALID_MATERIAL_KINDS: Readonly<Record<string, ConnectorMaterialKind>> = {
  instructions: "instructions",
  skill: "skill",
  mcp: "mcp",
  session: "session",
};

function mapConnectorMaterialItem(pb: ConnectorMaterialItem): ConnectorMaterialItemSummary {
  return {
    id: pb.id,
    kind: VALID_MATERIAL_KINDS[pb.kind] ?? "instructions",
    source: pb.source,
    scope: pb.scope,
    name: pb.name,
    projectName: pb.projectName || undefined,
    projectPath: pb.projectPath || undefined,
    preview: pb.preview,
    scrubbedKeys: [...pb.scrubbedKeys],
    sizeBytes: Number(pb.sizeBytes),
    selectedByDefault: Boolean(pb.selectedByDefault),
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

export function mapConnectorMaterialsScan(
  pb?: ConnectorMaterialsScanResponse
): ConnectorMaterialsScanSummary {
  if (!pb) {
    return { discoveryGranted: false, items: [], warnings: [], totalScrubbedKeys: 0 };
  }
  return {
    discoveryGranted: Boolean(pb.discoveryGranted),
    items: pb.items.map(mapConnectorMaterialItem),
    warnings: [...pb.warnings],
    totalScrubbedKeys: Number(pb.totalScrubbedKeys),
  };
}

export function mapConnectorMaterialsPush(
  pb: ConnectorMaterialsPushResponse
): ConnectorMaterialsPushReceipt {
  return {
    stagingId: pb.stagingId,
    deviceName: pb.deviceName,
    itemCount: Number(pb.itemCount),
    createdAt: pb.createdAt,
    expiresAt: pb.expiresAt,
    confirmUrl: pb.confirmUrl,
    warnings: [...pb.warnings],
  };
}

export function mapConnectorMaterialsExport(
  pb: ConnectorMaterialsExportZipResponse
): ConnectorMaterialsExportReceipt {
  return {
    filePath: pb.filePath,
    itemCount: Number(pb.itemCount),
    sizeBytes: Number(pb.sizeBytes),
    warnings: [...pb.warnings],
  };
}
