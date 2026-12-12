import type { SshConnectionStateName, SshHostProfile, SshHostProfileItem } from "@solir/protocol";

const SSH_STATE_MAP: Readonly<Record<string, SshConnectionStateName>> = {
  disconnected: "disconnected",
  connecting: "connecting",
  connected: "connected",
  error: "error",
};

const DEFAULT_SSH_PORT = 22;
const DEFAULT_REMOTE_SOCKET_PATH = "~/.solir/solird.sock";

export function mapSshHostProfile(pb: SshHostProfile): SshHostProfileItem {
  let port = DEFAULT_SSH_PORT;
  if (pb.port > 0) {
    port = pb.port;
  }
  return {
    id: pb.id,
    name: pb.name,
    host: pb.host,
    port,
    username: pb.username,
    identityPath: pb.identityPath || undefined,
    fidoResidentAuth: pb.fidoResidentAuth,
    strictKnownHosts: pb.strictKnownHosts,
    knownHostsPath: pb.knownHostsPath || undefined,
    remoteSocketPath: pb.remoteSocketPath || DEFAULT_REMOTE_SOCKET_PATH,
    localTunnelSocket: pb.localTunnelSocket || undefined,
    state: SSH_STATE_MAP[pb.state] ?? "disconnected",
    lastError: pb.lastError || undefined,
    lastConnectedAt: pb.lastConnectedAt || undefined,
  };
}
