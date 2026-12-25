import {
  BootstrapRequestSchema,
  BootstrapResponseSchema,
  ClefOp,
  ListToolsRequestSchema,
  ListToolsResponseSchema,
  type CLIRuntimeInfo,
  type MCPServerInfo,
  type SkillInfo,
  type ToolEntrySummary,
} from "@solir/protocol";
import type { ClefClient } from "../clef/client";
import { mapMcpServer, mapSkill } from "../clef/catalogMappers";
import { mapToolEntry } from "../clef/mappers";

export interface DiscoveryInventory {
  readonly tools: readonly ToolEntrySummary[];
  readonly miseDetected: boolean;
  readonly skills: readonly SkillInfo[];
  readonly mcpServers: readonly MCPServerInfo[];
}

export async function refreshDiscoveryInventory(
  clef: ClefClient,
  allowPathScan: boolean
): Promise<DiscoveryInventory> {
  const toolsRes = await clef.call({
    op: ClefOp.TOOLS_LIST,
    reqSchema: ListToolsRequestSchema,
    reqInit: {},
    resSchema: ListToolsResponseSchema,
  });
  const tools = toolsRes.tools.map(mapToolEntry);
  if (!allowPathScan) {
    return {
      tools,
      miseDetected: toolsRes.miseDetected,
      skills: [],
      mcpServers: [],
    };
  }
  const boot = await clef.call({
    op: ClefOp.SESSION_BOOTSTRAP,
    reqSchema: BootstrapRequestSchema,
    reqInit: {},
    resSchema: BootstrapResponseSchema,
  });
  return {
    tools,
    miseDetected: toolsRes.miseDetected,
    skills: boot.skills.map(mapSkill),
    mcpServers: boot.mcpServers.map(mapMcpServer),
  };
}

export function syncClisFromTools(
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
