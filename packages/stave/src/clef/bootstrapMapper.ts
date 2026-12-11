import type {
  AgentProfile,
  BootstrapResponse,
  P2PStatus,
  WorkspaceLayoutMode,
} from "@solir/protocol";
import {
  parseWorkspaceLayoutMode,
  type AuthoritativeApprovalRecord,
  type StaveState,
  type TopicCursorState,
} from "../state/store";
import {
  mapApprovalRecord,
  mapPermissionMode,
  mapProject,
  mapSandboxSettings,
  mapSession,
  mapToolEntry,
} from "./mappers";
import {
  mapCliRuntime,
  mapMaasState,
  mapMcpServer,
  mapSkill,
  mapWorkspaceTab,
} from "./catalogMappers";

const DEFAULT_P2P_STATUS: P2PStatus = {
  product: "Solir",
  architecture: "Stave x Clef",
  transport: "unix-socket",
  mode: "local-first",
  byoRelayUrl: "",
  pqcHandshake: "X25519+ML-KEM-1024",
  pqcUpdater: "TUF+Ed25519+ML-DSA-87",
};

function mapBootstrapProfiles(list: readonly AgentProfile[]) {
  return list.map((p) => ({
    id: p.id,
    name: p.name,
    role: p.role,
    description: p.description,
    defaultModelId: p.defaultToolId,
    systemPrompt: p.systemPrompt || undefined,
    completedCount: p.completedCount,
  }));
}

function mapBootstrapP2P(pb: BootstrapResponse["p2p"]): P2PStatus {
  if (!pb) return { ...DEFAULT_P2P_STATUS };
  return {
    product: pb.product || DEFAULT_P2P_STATUS.product,
    architecture: pb.architecture || DEFAULT_P2P_STATUS.architecture,
    transport: pb.transport || DEFAULT_P2P_STATUS.transport,
    mode: pb.mode || DEFAULT_P2P_STATUS.mode,
    byoRelayUrl: pb.byoRelayUrl,
    pqcHandshake: pb.pqcHandshake || DEFAULT_P2P_STATUS.pqcHandshake,
    pqcUpdater: pb.pqcUpdater || DEFAULT_P2P_STATUS.pqcUpdater,
    nodeId: pb.nodeId || undefined,
  };
}

function parseTopicCursors(
  topicSeqs: Readonly<Record<string, bigint>>,
  daemonEpoch: number
): Readonly<Record<number, TopicCursorState>> {
  const cursors: Record<number, TopicCursorState> = {};
  for (const [rawTopic, rawSeq] of Object.entries(topicSeqs)) {
    const topic = Number(rawTopic);
    if (!Number.isInteger(topic) || topic <= 0) continue;
    cursors[topic] = { epoch: daemonEpoch, seq: Number(rawSeq) };
  }
  return cursors;
}

export interface ParsedBootstrapState {
  readonly daemonEpoch: number;
  readonly topicCursors: Readonly<Record<number, TopicCursorState>>;
  readonly workspaceTabs: StaveState["workspaceTabs"];
  readonly activeWorkspaceTabId: string;
  readonly workspaceLayoutMode: WorkspaceLayoutMode;
  readonly workbenchOpen: boolean;
  readonly permissionMode: StaveState["permissionMode"];
  readonly sandbox: StaveState["sandbox"];
  readonly tools: StaveState["tools"];
  readonly projects: StaveState["projects"];
  readonly sessions: StaveState["sessions"];
  readonly employees: StaveState["employees"];
  readonly clis: StaveState["clis"];
  readonly skills: StaveState["skills"];
  readonly mcpServers: StaveState["mcpServers"];
  readonly maas: StaveState["maas"];
  readonly p2p: StaveState["p2p"];
  readonly approvalsById: Readonly<Record<string, AuthoritativeApprovalRecord>>;
}

export function resolveActiveSessionId(
  sessions: readonly { readonly id: string; readonly archived?: boolean }[],
  currentId: string
): string {
  const activeSessions = sessions.filter((s) => !s.archived);
  if (activeSessions.some((s) => s.id === currentId)) return currentId;
  return activeSessions[0]?.id ?? sessions[0]?.id ?? currentId;
}

function resolveBootstrapLayoutMode(rawMode: unknown, tabCount: number): WorkspaceLayoutMode {
  const parsed = parseWorkspaceLayoutMode(rawMode);
  if (!parsed) return "chat";
  if (parsed === "full" && tabCount === 0) return "chat";
  return parsed;
}

export function parseBootstrapState(boot: BootstrapResponse): ParsedBootstrapState {
  const daemonEpoch = Number(boot.daemonEpoch);
  const approvalsById: Record<string, AuthoritativeApprovalRecord> = {};
  for (const ap of boot.approvals) {
    const record = mapApprovalRecord(ap);
    approvalsById[record.id] = record;
  }
  let sandbox: StaveState["sandbox"] = null;
  if (boot.sandbox) {
    sandbox = mapSandboxSettings(boot.sandbox);
  }
  const workspaceTabs = boot.workspaceTabs.map(mapWorkspaceTab);
  const workspaceLayoutMode = resolveBootstrapLayoutMode(
    boot.workspaceLayoutMode,
    workspaceTabs.length
  );
  return {
    daemonEpoch,
    topicCursors: parseTopicCursors(boot.topicSeqs, daemonEpoch),
    workspaceTabs,
    activeWorkspaceTabId: boot.activeWorkspaceTabId,
    workspaceLayoutMode,
    workbenchOpen: workspaceLayoutMode !== "chat",
    permissionMode: mapPermissionMode(boot.permissionMode),
    sandbox,
    tools: boot.tools.map(mapToolEntry),
    projects: boot.projects.map(mapProject),
    sessions: boot.sessions.map(mapSession),
    employees: mapBootstrapProfiles(boot.profiles),
    clis: boot.clis.map(mapCliRuntime),
    skills: boot.skills.map(mapSkill),
    mcpServers: boot.mcpServers.map(mapMcpServer),
    maas: mapMaasState(boot.maas),
    p2p: mapBootstrapP2P(boot.p2p),
    approvalsById,
  };
}
