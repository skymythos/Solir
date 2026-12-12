import {
  ClefOp,
  SshHostConnectRequestSchema,
  SshHostDeleteRequestSchema,
  SshHostDeleteResponseSchema,
  SshHostDisconnectRequestSchema,
  SshHostProfileSchema,
  SshHostsListRequestSchema,
  SshHostsListResponseSchema,
  SshHostUpsertRequestSchema,
  type SshHostProfileItem,
} from "@solir/protocol";
import { mapSshHostProfile } from "../clef/remoteMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { runWithErrorToast, type ControllerContext } from "./types";

export type RemoteSshHandlers = Pick<
  ParsedIntentRegistry,
  "ssh.refresh" | "ssh.upsert" | "ssh.delete" | "ssh.connect" | "ssh.disconnect"
>;

function upsertSshHost(
  list: readonly SshHostProfileItem[],
  entry: SshHostProfileItem
): readonly SshHostProfileItem[] {
  const idx = list.findIndex((item) => item.id === entry.id);
  if (idx === -1) return [...list, entry];
  return list.map((item, i) => {
    if (i === idx) return entry;
    return item;
  });
}

async function handleSshRefresh(ctx: ControllerContext): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load SSH hosts", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.REMOTE_SSH_LIST,
      reqSchema: SshHostsListRequestSchema,
      reqInit: {},
      resSchema: SshHostsListResponseSchema,
    });
    ctx.store.setState({ sshHosts: res.hosts.map(mapSshHostProfile) });
  });
}

async function handleSshUpsert(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ssh.upsert">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to save SSH host", async () => {
    const profile = mapSshHostProfile(
      await ctx.clef.call({
        op: ClefOp.REMOTE_SSH_UPSERT,
        reqSchema: SshHostUpsertRequestSchema,
        reqInit: {
          host: {
            id: intent.id ?? "",
            name: intent.name,
            host: intent.host,
            port: intent.port,
            username: intent.username,
            identityPath: intent.identityPath ?? "",
            fidoResidentAuth: intent.fidoResidentAuth,
            strictKnownHosts: intent.strictKnownHosts,
            knownHostsPath: intent.knownHostsPath ?? "",
            remoteSocketPath: intent.remoteSocketPath,
            localTunnelSocket: "",
            state: "",
            lastError: "",
            lastConnectedAt: "",
          },
        },
        resSchema: SshHostProfileSchema,
      })
    );
    ctx.store.setState((s) => ({ sshHosts: upsertSshHost(s.sshHosts, profile) }));
    ctx.showToast(`Saved SSH host "${profile.name || profile.host}"`);
  });
}

async function handleSshDelete(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ssh.delete">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to delete SSH host", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.REMOTE_SSH_DELETE,
      reqSchema: SshHostDeleteRequestSchema,
      reqInit: { hostId: intent.hostId },
      resSchema: SshHostDeleteResponseSchema,
    });
    if (!res.deleted) return;
    const removedId = res.hostId || intent.hostId;
    ctx.store.setState((s) => ({
      sshHosts: s.sshHosts.filter((item) => item.id !== removedId),
    }));
    ctx.showToast("SSH host removed");
  });
}

async function handleSshConnect(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ssh.connect">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to connect SSH host", async () => {
    const profile = mapSshHostProfile(
      await ctx.clef.call({
        op: ClefOp.REMOTE_SSH_CONNECT,
        reqSchema: SshHostConnectRequestSchema,
        reqInit: { hostId: intent.hostId },
        resSchema: SshHostProfileSchema,
      })
    );
    ctx.store.setState((s) => ({ sshHosts: upsertSshHost(s.sshHosts, profile) }));
    if (profile.state === "error") {
      ctx.showToast(profile.lastError || "SSH connection failed");
      return;
    }
    ctx.showToast(`Connected SSH host "${profile.name || profile.host}"`);
  });
}

async function handleSshDisconnect(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ssh.disconnect">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to disconnect SSH host", async () => {
    const profile = mapSshHostProfile(
      await ctx.clef.call({
        op: ClefOp.REMOTE_SSH_DISCONNECT,
        reqSchema: SshHostDisconnectRequestSchema,
        reqInit: { hostId: intent.hostId },
        resSchema: SshHostProfileSchema,
      })
    );
    ctx.store.setState((s) => ({ sshHosts: upsertSshHost(s.sshHosts, profile) }));
    ctx.showToast(`Disconnected SSH host "${profile.name || profile.host}"`);
  });
}

export function createRemoteSshHandlers(ctx: ControllerContext): RemoteSshHandlers {
  return {
    "ssh.refresh": () => handleSshRefresh(ctx),
    "ssh.upsert": (intent) => handleSshUpsert(ctx, intent),
    "ssh.delete": (intent) => handleSshDelete(ctx, intent),
    "ssh.connect": (intent) => handleSshConnect(ctx, intent),
    "ssh.disconnect": (intent) => handleSshDisconnect(ctx, intent),
  };
}
