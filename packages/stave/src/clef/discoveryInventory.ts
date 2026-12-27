import {
  BootstrapRequestSchema,
  BootstrapResponseSchema,
  ClefOp,
  ListToolsRequestSchema,
  ListToolsResponseSchema,
  type CLIRuntimeInfo,
  type MessageShape,
  type ToolEntrySummary,
} from "@solir/protocol";
import type { ClefClient } from "./client";
import { mapToolEntry } from "./toolMappers";
import { mapMcpServer, mapSkill } from "./catalogMappers";

export function readTools(clef: ClefClient) {
  return clef.call({
    op: ClefOp.TOOLS_LIST,
    reqSchema: ListToolsRequestSchema,
    reqInit: {},
    resSchema: ListToolsResponseSchema,
  });
}

export async function refreshDiscoveryInventory(clef: ClefClient, allowPathScan: boolean) {
  const tools = await readTools(clef);
  if (!allowPathScan) return { tools, skills: [], mcpServers: [] };
  const boot = await clef.call({
    op: ClefOp.SESSION_BOOTSTRAP,
    reqSchema: BootstrapRequestSchema,
    reqInit: {},
    resSchema: BootstrapResponseSchema,
  });
  return {
    tools,
    skills: boot.skills.map(mapSkill),
    mcpServers: boot.mcpServers.map(mapMcpServer),
  };
}

function syncClisFromTools(
  clis: readonly CLIRuntimeInfo[],
  tools: readonly ToolEntrySummary[]
): readonly CLIRuntimeInfo[] {
  if (clis.length === 0 || tools.length === 0) return clis;
  const byId = new Map(tools.map((t) => [t.id, t]));
  return clis.map((cli) => {
    const tool = byId.get(cli.id);
    if (!tool) return cli;
    return {
      ...cli,
      found: tool.installed,
      path: tool.binaryPath,
      ver: tool.version,
    };
  });
}

type CliInventory = { readonly clis: readonly CLIRuntimeInfo[] };
type Inventory = MessageShape<typeof ListToolsResponseSchema>;

export function installedTools(state: CliInventory, result: Inventory) {
  const tools = result.tools.map(mapToolEntry);
  return { tools, clis: syncClisFromTools(state.clis, tools) };
}

export function discoveryPatch(result: Inventory) {
  return (state: CliInventory) => ({
    ...installedTools(state, result),
    miseDetected: result.miseDetected,
  });
}
