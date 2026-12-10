import type {
  MCPServerInfo,
  SessionMcpUsage,
  SessionThreadSummary,
  StreamBlock,
} from "@solir/protocol";
import type { StaveState } from "./types";

export interface DerivedSessionOverview {
  readonly threads: readonly SessionThreadSummary[];
  readonly mcpUsage: readonly SessionMcpUsage[];
  readonly toolCallCount: number;
}

export type SessionOverviewInput = Pick<
  StaveState,
  | "activeSessionId"
  | "blockIdsBySession"
  | "blocksById"
  | "composerMountedMcps"
  | "mcpServers"
  | "threadsBySession"
>;

interface McpAccumulator {
  callCount: number;
  tools: Set<string>;
  hasError: boolean;
  active: boolean;
  mounted: boolean;
}

function matchPrefixedMcp(toolName: string): string | null {
  if (toolName.startsWith("mcp__")) {
    const rest = toolName.slice(5);
    const sep = rest.indexOf("__");
    if (sep > 0) return rest.slice(0, sep);
    return rest || null;
  }
  if (toolName.startsWith("mcp.")) {
    return toolName.split(".")[1] || null;
  }
  if (toolName.startsWith("project_")) {
    return "skybot-coordinator";
  }
  return null;
}

function matchMcpServer(toolName: string, knownServers: readonly MCPServerInfo[]): string | null {
  const direct = matchPrefixedMcp(toolName);
  if (direct) return direct;
  const lower = toolName.toLowerCase();
  const known = knownServers.find(
    (s) =>
      lower.startsWith(`${s.name.toLowerCase()}__`) || lower.startsWith(`${s.id.toLowerCase()}__`)
  );
  return known?.name ?? null;
}

function ensureBucket(
  map: Map<string, McpAccumulator>,
  server: string,
  mounted: boolean
): McpAccumulator {
  const existing = map.get(server);
  if (existing) {
    if (mounted) existing.mounted = true;
    return existing;
  }
  const next: McpAccumulator = {
    callCount: 0,
    tools: new Set<string>(),
    hasError: false,
    active: false,
    mounted,
  };
  map.set(server, next);
  return next;
}

function recordToolCallBlock(
  blk: StreamBlock,
  knownServers: readonly MCPServerInfo[],
  mountedSet: Set<string>,
  map: Map<string, McpAccumulator>
): void {
  const toolName = blk.meta?.command || blk.title || "";
  if (!toolName) return;
  const server = matchMcpServer(toolName, knownServers);
  if (!server) return;
  const bucket = ensureBucket(map, server, mountedSet.has(server));
  bucket.callCount += 1;
  bucket.tools.add(toolName);
  if (blk.meta?.isError) bucket.hasError = true;
  if (blk.streaming) bucket.active = true;
}

export function deriveSessionOverview(state: SessionOverviewInput): DerivedSessionOverview {
  const sessionId = state.activeSessionId;
  let blockIds: readonly string[] = [];
  if (sessionId) {
    blockIds = state.blockIdsBySession[sessionId] ?? [];
  }
  const mountedSet = new Set(state.composerMountedMcps);
  const map = new Map<string, McpAccumulator>();
  let toolCallCount = 0;

  for (const name of mountedSet) {
    ensureBucket(map, name, true);
  }
  for (const id of blockIds) {
    const blk = state.blocksById[id];
    if (!blk || blk.kind !== "tool_call") continue;
    toolCallCount += 1;
    recordToolCallBlock(blk, state.mcpServers, mountedSet, map);
  }

  const mcpUsage: SessionMcpUsage[] = Array.from(map.entries()).map(([server, acc]) => ({
    server,
    callCount: acc.callCount,
    tools: Array.from(acc.tools),
    hasError: acc.hasError,
    active: acc.active,
    mounted: acc.mounted,
  }));

  let threads: readonly SessionThreadSummary[] = [];
  if (sessionId) {
    threads = state.threadsBySession[sessionId] ?? [];
  }
  return { threads, mcpUsage, toolCallCount };
}
