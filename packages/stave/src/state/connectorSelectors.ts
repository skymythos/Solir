import type { ConnectorClusterProfileSummary, ExecutionEnvironmentName } from "@solir/protocol";
import type { StaveState } from "./types";

export function activeConnectorCluster(state: StaveState): ConnectorClusterProfileSummary | null {
  const profiles = state.connector.profiles;
  if (profiles.length === 0) return null;
  const active = profiles.find((p) => p.clusterId === state.connector.activeClusterId);
  return active ?? profiles[0] ?? null;
}

export function isSessionLocationPinned(state: StaveState): boolean {
  const active = state.sessions.find((s) => s.id === state.activeSessionId);
  if (!active) return false;
  const blocks = state.blockIdsBySession[active.id] ?? [];
  return blocks.length > 0 || active.eventCount > 0;
}

export function resolvedTargetEnv(state: StaveState): ExecutionEnvironmentName {
  if (isSessionLocationPinned(state)) {
    const active = state.sessions.find((s) => s.id === state.activeSessionId);
    return active?.executionEnv ?? "local";
  }
  return state.composerTargetEnv;
}

export function resolvedTargetClusterId(state: StaveState): string {
  if (isSessionLocationPinned(state)) {
    const active = state.sessions.find((s) => s.id === state.activeSessionId);
    return active?.clusterId || state.connector.activeClusterId;
  }
  return state.composerTargetClusterId || state.connector.activeClusterId;
}

export function resolvedTargetSshHostId(state: StaveState): string {
  if (isSessionLocationPinned(state)) {
    const active = state.sessions.find((s) => s.id === state.activeSessionId);
    return active?.sshHostId ?? "";
  }
  return state.composerTargetSshHostId;
}

export function resolvedTargetLocation(state: StaveState): {
  readonly env: ExecutionEnvironmentName;
  readonly clusterId: string;
  readonly sshHostId: string;
} {
  return {
    env: resolvedTargetEnv(state),
    clusterId: resolvedTargetClusterId(state),
    sshHostId: resolvedTargetSshHostId(state),
  };
}
