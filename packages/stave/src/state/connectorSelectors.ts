import type { ConnectorClusterProfileSummary, ExecutionEnvironmentName } from "@solir/protocol";
import type { ComposerView } from "./viewTypes";
import type { StaveState } from "./types";

export function activeConnectorCluster(state: StaveState): ConnectorClusterProfileSummary | null {
  const profiles = state.connector.profiles;
  if (profiles.length === 0) return null;
  const active = profiles.find((p) => p.clusterId === state.connector.activeClusterId);
  return active ?? profiles[0] ?? null;
}

function pinnedSession(state: StaveState, sessionId: string) {
  const session = state.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  if (session.eventCount > 0 || state.blockIdsBySession[sessionId]?.length) return session;
}

export function isSessionLocationPinned(state: StaveState) {
  return Boolean(pinnedSession(state, state.activeSessionId));
}

export function resolvedTargetLocation(state: StaveState, view: ComposerView = state) {
  const pinned = pinnedSession(state, view.activeSessionId);
  if (pinned)
    return {
      env: pinned.executionEnv ?? "local",
      sshHostId: pinned.sshHostId ?? "",
      clusterId: pinned.clusterId || state.connector.activeClusterId,
    };
  return {
    env: view.composerTargetEnv,
    sshHostId: view.composerTargetSshHostId,
    clusterId: view.composerTargetClusterId || state.connector.activeClusterId,
  };
}

export function resolvedTargetEnv(state: StaveState): ExecutionEnvironmentName {
  return resolvedTargetLocation(state).env;
}

export function resolvedTargetClusterId(state: StaveState): string {
  return resolvedTargetLocation(state).clusterId;
}

export function resolvedTargetSshHostId(state: StaveState): string {
  return resolvedTargetLocation(state).sshHostId;
}
