import {
  AllowDomainRequestSchema,
  ClefOp,
  GrantPathRequestSchema,
  ImportAuthRequestSchema,
  ImportAuthResponseSchema,
  ListToolsRequestSchema,
  ListToolsResponseSchema,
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
import { mapSandboxSettings, mapToolEntry, toPbGrantScope } from "../clef/mappers";
import type { ParsedIntentRegistry } from "../intents";
import { syncClisFromTools } from "./toolsSync";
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
  | "sandbox.setComputerUse"
  | "computerUse.refreshStatus"
  | "computerUse.requestPermissions"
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

function createComputerUseHandlers(
  ctx: ControllerContext
): Pick<
  SandboxHandlers,
  "sandbox.setComputerUse" | "computerUse.refreshStatus" | "computerUse.requestPermissions"
> {
  return {
    "sandbox.setComputerUse": async (intent) => {
      ctx.store.setState({ computerUseBusy: true });
      try {
        await runWithErrorToast(ctx, "Failed to update Computer Use setting", async () => {
          const res = await ctx.clef.call({
            op: ClefOp.SANDBOX_SET_COMPUTER_USE,
            reqSchema: SetComputerUseRequestSchema,
            reqInit: { enabled: intent.enabled },
            resSchema: SandboxSettingsSchema,
          });
          ctx.store.setState({ sandbox: mapSandboxSettings(res) });
          const hostCua = ctx.native.desktop.computerUse;
          if (!hostCua) return;
          const hostStatus = await hostCua.setEnabled(intent.enabled);
          ctx.store.setState({ computerUseHost: hostStatus });
          if (intent.enabled && !hostStatus.running && hostStatus.error) {
            ctx.showToast(hostStatus.error);
          }
        });
      } finally {
        ctx.store.setState({ computerUseBusy: false });
      }
    },
    "computerUse.refreshStatus": async () => {
      const hostCua = ctx.native.desktop.computerUse;
      if (!hostCua) return;
      const hostStatus = await hostCua.status();
      ctx.store.setState({ computerUseHost: hostStatus });
    },
    "computerUse.requestPermissions": async () => {
      const hostCua = ctx.native.desktop.computerUse;
      if (!hostCua) return;
      ctx.store.setState({ computerUseBusy: true });
      try {
        let hostStatus = await hostCua.requestPermissions();
        const policyEnabled = ctx.store.getState().sandbox?.computerUse.enabled ?? false;
        const permsReady = hostStatus.accessibilityGranted && hostStatus.screenRecordingGranted;
        if (policyEnabled && permsReady && !hostStatus.running) {
          hostStatus = await hostCua.setEnabled(true);
        }
        ctx.store.setState({ computerUseHost: hostStatus });
      } finally {
        ctx.store.setState({ computerUseBusy: false });
      }
    },
  };
}

export function createSandboxHandlers(ctx: ControllerContext): SandboxHandlers {
  return {
    ...createPathHandlers(ctx),
    ...createComputerUseHandlers(ctx),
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
        const toolsRes = await ctx.clef.call({
          op: ClefOp.TOOLS_LIST,
          reqSchema: ListToolsRequestSchema,
          reqInit: {},
          resSchema: ListToolsResponseSchema,
        });
        const tools = toolsRes.tools.map(mapToolEntry);
        ctx.store.setState((s) => ({
          sandbox: mapSandboxSettings(res),
          tools,
          miseDetected: toolsRes.miseDetected,
          clis: syncClisFromTools(s.clis, tools),
        }));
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
        const toolsRes = await ctx.clef.call({
          op: ClefOp.TOOLS_LIST,
          reqSchema: ListToolsRequestSchema,
          reqInit: {},
          resSchema: ListToolsResponseSchema,
        });
        const tools = toolsRes.tools.map(mapToolEntry);
        ctx.store.setState((s) => ({
          tools,
          miseDetected: toolsRes.miseDetected,
          clis: syncClisFromTools(s.clis, tools),
        }));
        ctx.showToast(ctx.i18n.t("web:settings.authImported"));
      }),
  };
}
