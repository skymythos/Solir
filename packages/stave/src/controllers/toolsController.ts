import {
  CheckToolUpdatesRequestSchema,
  ClefOp,
  DetectHostAppsRequestSchema,
  DetectHostAppsResponseSchema,
  InstallMethodKind as PbInstallKind,
  InstallToolRequestSchema,
  ListToolsResponseSchema,
  PermissionMode as PbPermissionMode,
  ScanToolsRequestSchema,
  SetPermissionModeRequestSchema,
  SetToolPathRequestSchema,
  UpgradeToolRequestSchema,
  type PermissionModeName,
  type ToolInstallOption,
} from "@solir/protocol";
import { mapHostAppEntry, mapToolEntry } from "../clef/mappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents";
import { resolveCliSelection } from "../state/cliSelection";
import { syncClisFromTools } from "./toolsSync";
import { runWithErrorToast, type ControllerContext } from "./types";

type ToolsHandlers = Pick<
  ParsedIntentRegistry,
  | "tools.scan"
  | "tools.detectHostApps"
  | "tools.checkUpdates"
  | "tools.setPath"
  | "tools.install"
  | "tools.upgrade"
  | "settings.setPermissionMode"
>;

const INSTALL_METHOD_PB: Readonly<Record<ToolInstallOption["kind"], PbInstallKind>> = {
  official_binary: PbInstallKind.OFFICIAL_BINARY,
  mise: PbInstallKind.MISE,
  homebrew: PbInstallKind.HOMEBREW,
  npm: PbInstallKind.NPM,
  cargo: PbInstallKind.CARGO,
};

const PERMISSION_MODE_PB: Readonly<Record<Exclude<PermissionModeName, "auto">, PbPermissionMode>> =
  {
    strict: PbPermissionMode.STRICT,
    standard: PbPermissionMode.STANDARD,
  };

function toPbInstallMethod(method: ToolInstallOption["kind"] | undefined): PbInstallKind {
  if (!method) return PbInstallKind.UNSPECIFIED;
  return INSTALL_METHOD_PB[method];
}

async function handleDetectHostApps(ctx: ControllerContext): Promise<void> {
  await runWithErrorToast(ctx, "Failed to detect host apps", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.TOOLS_DETECT_HOST_APPS,
      reqSchema: DetectHostAppsRequestSchema,
      reqInit: {},
      resSchema: DetectHostAppsResponseSchema,
    });
    ctx.store.setState({
      hostApps: res.apps.map(mapHostAppEntry),
      hostAppsDiscoveryGranted: Boolean(res.discoveryGranted),
    });
  });
}

async function handleToolsCheckUpdates(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"tools.checkUpdates">
): Promise<void> {
  ctx.store.setState({ toolsCheckingUpdates: true });
  try {
    await runWithErrorToast(ctx, "Failed to check tool updates", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.TOOLS_CHECK_UPDATES,
        reqSchema: CheckToolUpdatesRequestSchema,
        reqInit: {
          toolIds: [...intent.toolIds],
          forceRefresh: intent.forceRefresh,
        },
        resSchema: ListToolsResponseSchema,
      });
      const tools = res.tools.map(mapToolEntry);
      ctx.store.setState((s) => ({
        tools,
        miseDetected: res.miseDetected,
        clis: syncClisFromTools(s.clis, tools),
      }));
    });
  } finally {
    ctx.store.setState({ toolsCheckingUpdates: false });
  }
}

export function createToolsHandlers(ctx: ControllerContext): ToolsHandlers {
  return {
    "tools.scan": (intent) =>
      runWithErrorToast(ctx, "Failed to scan tools", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.TOOLS_SCAN,
          reqSchema: ScanToolsRequestSchema,
          reqInit: { includeAuthCheck: intent.includeAuthCheck },
          resSchema: ListToolsResponseSchema,
        });
        const tools = res.tools.map(mapToolEntry);
        ctx.store.setState((s) => ({
          tools,
          miseDetected: res.miseDetected,
          clis: syncClisFromTools(s.clis, tools),
        }));
      }),
    "tools.detectHostApps": () => handleDetectHostApps(ctx),
    "tools.checkUpdates": (intent) => handleToolsCheckUpdates(ctx, intent),
    "tools.setPath": (intent) =>
      runWithErrorToast(ctx, "Failed to set tool path", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.TOOLS_SET_PATH,
          reqSchema: SetToolPathRequestSchema,
          reqInit: { toolId: intent.toolId, customPath: intent.customPath },
          resSchema: ListToolsResponseSchema,
        });
        const tools = res.tools.map(mapToolEntry);
        ctx.store.setState((s) => {
          const clis = syncClisFromTools(s.clis, tools);
          if (s.activeSessionId || !clis.some((c) => c.id === intent.toolId && c.found))
            return { tools, clis };
          return { tools, clis, ...resolveCliSelection(clis, intent.toolId) };
        });
      }),
    "tools.install": (intent) =>
      runWithErrorToast(ctx, "Failed to install tool", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.TOOLS_INSTALL,
          reqSchema: InstallToolRequestSchema,
          reqInit: {
            toolId: intent.toolId,
            method: toPbInstallMethod(intent.method),
          },
          resSchema: ListToolsResponseSchema,
        });
        const tools = res.tools.map(mapToolEntry);
        ctx.store.setState((s) => ({ tools, clis: syncClisFromTools(s.clis, tools) }));
        ctx.showToast(`Installed ${intent.toolId}`);
      }),
    "tools.upgrade": (intent) =>
      runWithErrorToast(ctx, "Failed to upgrade tool", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.TOOLS_UPGRADE,
          reqSchema: UpgradeToolRequestSchema,
          reqInit: { toolId: intent.toolId },
          resSchema: ListToolsResponseSchema,
        });
        const tools = res.tools.map(mapToolEntry);
        ctx.store.setState((s) => ({ tools, clis: syncClisFromTools(s.clis, tools) }));
        ctx.showToast(`Upgraded ${intent.toolId}`);
      }),
    "settings.setPermissionMode": (intent) =>
      runWithErrorToast(ctx, "Failed to update permission mode", async () => {
        await ctx.clef.call({
          op: ClefOp.SETTINGS_SET_PERMISSION_MODE,
          reqSchema: SetPermissionModeRequestSchema,
          reqInit: { mode: PERMISSION_MODE_PB[intent.mode] },
          resSchema: SetPermissionModeRequestSchema,
        });
        ctx.store.setState({ permissionMode: intent.mode });
      }),
  };
}
