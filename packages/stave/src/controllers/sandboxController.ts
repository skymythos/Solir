import {
  AllowDomainRequestSchema,
  ClefOp,
  GrantPathRequestSchema,
  ImportAuthRequestSchema,
  ImportAuthResponseSchema,
  MoveSandboxRequestSchema,
  PathAccessMode as PbPathAccessMode,
  RemoveDomainRequestSchema,
  RevokePathRequestSchema,
  SandboxSettingsSchema,
  SetComputerUseRequestSchema,
  SetDiscoveryAccessRequestSchema,
  type GrantScopeName,
  type PathAccessName,
} from "@solir/protocol";
import { mapSandboxSettings, toPbGrantScope } from "../clef/mappers";
import { computerUseAccess, unavailableComputerUseHost } from "@solir/native-spec";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import { discoveryPatch, readTools, refreshDiscoveryInventory } from "../clef/discoveryInventory";
import { runWithErrorToast, type ControllerContext } from "./types";

type SandboxHandlers = Pick<
  ParsedIntentRegistry,
  | "sandbox.moveRoot"
  | "sandbox.setDiscovery"
  | "sandbox.grantPath"
  | "sandbox.pickAndGrantPath"
  | "sandbox.revokePath"
  | "sandbox.allowDomain"
  | "sandbox.removeDomain"
  | "sandbox.importAuth"
  | "workspace.openInHost"
>;

const PB_ACCESS_MODE: Readonly<Record<PathAccessName, PbPathAccessMode>> = {
  read_only: PbPathAccessMode.READ_ONLY,
  read_write: PbPathAccessMode.READ_WRITE,
};

function createPathHandlers(
  ctx: ControllerContext
): Pick<
  SandboxHandlers,
  "sandbox.grantPath" | "sandbox.pickAndGrantPath" | "sandbox.revokePath" | "workspace.openInHost"
> {
  const grantPath = async (
    path: string,
    access: PathAccessName,
    scope: GrantScopeName,
    projectId?: string
  ) => {
    await runWithErrorToast(ctx, "Failed to grant sandbox path", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.SANDBOX_GRANT_PATH,
        reqSchema: GrantPathRequestSchema,
        reqInit: {
          path,
          access: PB_ACCESS_MODE[access],
          scope: toPbGrantScope(scope),
          projectId: projectId ?? "",
        },
        resSchema: SandboxSettingsSchema,
      });
      ctx.store.setState({ sandbox: mapSandboxSettings(res) });
    });
  };

  return {
    "sandbox.grantPath": (intent) =>
      grantPath(intent.path, intent.access, intent.scope, intent.projectId),
    "sandbox.pickAndGrantPath": async (intent) => {
      const fileMod = ctx.native.desktop.file;
      if (!fileMod) {
        ctx.showToast("Desktop app required to browse local folders");
        return;
      }
      const picked = await fileMod.pickDirectory();
      if (!picked) return;
      await grantPath(picked, intent.access, intent.scope, intent.projectId);
    },
    "sandbox.revokePath": (intent) =>
      runWithErrorToast(ctx, "Failed to revoke sandbox path", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_REVOKE_PATH,
          reqSchema: RevokePathRequestSchema,
          reqInit: { path: intent.path, projectId: intent.projectId ?? "" },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState({ sandbox: mapSandboxSettings(res) });
      }),
    "workspace.openInHost": async (intent) => {
      const fileMod = ctx.native.desktop.file;
      if (!fileMod) {
        ctx.showToast("Desktop app required to open folders in host");
        return;
      }
      await runWithErrorToast(ctx, ctx.i18n.t("web:tree.openFailed"), () =>
        fileMod.openInHost(intent.path, intent.app)
      );
    },
  };
}

type ComputerUseAction = boolean | "restore" | "recheck" | "permissions";

async function setComputerUse(ctx: ControllerContext, enabled: boolean) {
  const res = await ctx.clef.call({
    op: ClefOp.SANDBOX_SET_COMPUTER_USE,
    reqSchema: SetComputerUseRequestSchema,
    reqInit: { enabled },
    resSchema: SandboxSettingsSchema,
  });
  return mapSandboxSettings(res);
}

export function createComputerUseHandlers(ctx: ControllerContext) {
  const policyEnabled = () => ctx.store.getState().sandbox?.computerUse.enabled;
  let generation = 0;
  let setting = false;

  async function sample(action: ComputerUseAction, current: () => boolean) {
    const host = ctx.native.desktop.computerUse;
    if (!host) return;
    if (typeof action === "boolean") return host.setEnabled(Boolean(policyEnabled()));
    if (action === "restore" && policyEnabled()) return host.setEnabled(true);
    if (action !== "permissions") return host.status();
    const status = await host.requestPermissions();
    if (status.running || computerUseAccess(status) !== "allowed") return status;
    if (current() && policyEnabled()) return host.setEnabled(true);
    return status;
  }

  async function run(action: ComputerUseAction) {
    if (setting && typeof action !== "boolean") return;
    setting = typeof action === "boolean";
    const ticket = ++generation;
    ctx.store.setState({ computerUseBusy: true });
    await runWithErrorToast(ctx, "Failed to update Computer Use setting", async () => {
      if (typeof action === "boolean") {
        const sandbox = await setComputerUse(ctx, action);
        if (ticket !== generation) return;
        ctx.store.setState({ sandbox });
      }
      const policy = policyEnabled();
      const current = () => ticket === generation && policyEnabled() === policy;
      const computerUseHost = await sample(action, current).catch((error: unknown) => {
        if (!current()) return;
        const required = ctx.store.getState().computerUseHost?.requiresPermissions;
        ctx.store.setState({ computerUseHost: unavailableComputerUseHost(required) });
        throw error;
      });
      if (!computerUseHost || !current()) return;
      ctx.store.setState({ computerUseHost });
      if (action === true && !computerUseHost.running && computerUseHost.error)
        ctx.showToast(computerUseHost.error);
    });
    if (ticket !== generation) return;
    setting = false;
    ctx.store.setState({ computerUseBusy: false });
  }

  return {
    bootstrap() {
      const ticket = generation;
      return async () => {
        if (ticket === generation && !ctx.store.getState().computerUseBusy) await run("restore");
      };
    },
    "sandbox.setComputerUse": ({ enabled }: { enabled: boolean }) => run(enabled),
    "computerUse.refreshStatus": () => run("recheck"),
    "computerUse.requestPermissions": () => run("permissions"),
  };
}

export function createSandboxHandlers(ctx: ControllerContext): SandboxHandlers {
  return {
    ...createPathHandlers(ctx),
    "sandbox.moveRoot": (intent) =>
      runWithErrorToast(ctx, "Failed to move sandbox root", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_MOVE_ROOT,
          reqSchema: MoveSandboxRequestSchema,
          reqInit: { newRootPath: intent.newRootPath },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState({ sandbox: mapSandboxSettings(res) });
        ctx.showToast(`Sandbox root moved to ${res.rootPath}`);
      }),
    "sandbox.setDiscovery": (intent) =>
      runWithErrorToast(ctx, "Failed to update discovery access", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_SET_DISCOVERY,
          reqSchema: SetDiscoveryAccessRequestSchema,
          reqInit: { allowPathScan: intent.allowPathScan, allowAuthCheck: intent.allowAuthCheck },
          resSchema: SandboxSettingsSchema,
        });
        const sandbox = mapSandboxSettings(res);
        const { tools, skills, mcpServers } = await refreshDiscoveryInventory(
          ctx.clef,
          sandbox.discovery.allowPathScan
        );
        const patch = discoveryPatch(tools);
        ctx.store.setState((s) => ({ sandbox, ...patch(s), skills, mcpServers }));
      }),
    "sandbox.allowDomain": (intent) =>
      runWithErrorToast(ctx, "Failed to allow sandbox domain", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_ALLOW_DOMAIN,
          reqSchema: AllowDomainRequestSchema,
          reqInit: {
            host: intent.host,
            scope: toPbGrantScope(intent.scope),
            projectId: intent.projectId ?? "",
          },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState({ sandbox: mapSandboxSettings(res) });
      }),
    "sandbox.removeDomain": (intent) =>
      runWithErrorToast(ctx, "Failed to remove sandbox domain", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_REMOVE_DOMAIN,
          reqSchema: RemoveDomainRequestSchema,
          reqInit: { host: intent.host, projectId: intent.projectId ?? "" },
          resSchema: SandboxSettingsSchema,
        });
        ctx.store.setState({ sandbox: mapSandboxSettings(res) });
      }),
    "sandbox.importAuth": (intent) =>
      runWithErrorToast(ctx, "Failed to import tool auth", async () => {
        const profileId =
          intent.profileId || ctx.store.getState().sandbox?.activeProfileId || "default";
        const res = await ctx.clef.call({
          op: ClefOp.SANDBOX_IMPORT_AUTH,
          reqSchema: ImportAuthRequestSchema,
          reqInit: { profileId, toolId: intent.toolId },
          resSchema: ImportAuthResponseSchema,
        });
        if (!res.imported) {
          ctx.showToast(ctx.i18n.t("web:settings.authNotFound"));
          return;
        }
        ctx.store.setState(discoveryPatch(await readTools(ctx.clef)));
        ctx.showToast(ctx.i18n.t("web:settings.authImported"));
      }),
  };
}
