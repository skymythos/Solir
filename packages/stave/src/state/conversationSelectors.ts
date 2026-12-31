import { goalStatus, turnStatus, CapabilityMode, type AgentCapabilities } from "@solir/protocol";
import { matchesActiveModel, matchesRunningModel } from "../types/runtimeModels";
import type { StaveState } from "./types";
import { resolvedTargetEnv } from "./connectorSelectors";

export type AgentFeature = {
  [K in keyof AgentCapabilities]: AgentCapabilities[K] extends CapabilityMode ? K : never;
}[keyof AgentCapabilities] &
  string;

type Session = StaveState["sessions"][number];

function availableHere(state: StaveState, session?: Session) {
  if (state.runtimeMode === "live" && !state.connected) return false;
  if (session?.archived || session?.sshHostId || session?.executionEnv === "remote") return false;
  return resolvedTargetEnv(state) === "local";
}

function compactReady(state: StaveState, session?: Session) {
  return session?.compactReady && session.revision && !state.isStreaming && !state.composerSending;
}

const sessionFeatures = new Set<AgentFeature>(["compact", "memory", "backgroundProcesses"]);

function selectedRuntime(state: StaveState, session?: Session) {
  if (!availableHere(state, session)) return;
  return state.clis.find((c) => c.id === state.selectedCli && c.enabled && c.found);
}

function selectedCapabilities(state: StaveState, session?: Session) {
  const cli = selectedRuntime(state, session);
  if (!cli?.capabilities) return;
  if (session?.cli !== cli.id || !session.agentCapabilities) return cli.capabilities;
  const current = session.agentCapabilities.currentModel || session.model;
  if (!matchesActiveModel(state.selectedModel, current)) return cli.capabilities;
  return session.agentCapabilities;
}

export function agentCapability(state: StaveState, feature: AgentFeature): CapabilityMode {
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  const caps = selectedCapabilities(state, session);
  if (!caps) return CapabilityMode.UNAVAILABLE;
  const mode = caps[feature];
  if (mode === CapabilityMode.UNSUPPORTED) return mode;
  if (sessionFeatures.has(feature) && session?.cli !== state.selectedCli)
    return CapabilityMode.UNAVAILABLE;
  if (feature === "compact" && !compactReady(state, session)) return CapabilityMode.UNAVAILABLE;
  return knownMode(mode);
}

function knownMode(mode?: CapabilityMode) {
  if (mode === CapabilityMode.NATIVE || mode === CapabilityMode.FALLBACK) return mode;
  return CapabilityMode.UNAVAILABLE;
}

export function supportsAgentFeature(state: StaveState, feature: AgentFeature) {
  return agentCapability(state, feature) === CapabilityMode.NATIVE;
}

export function canSteerDraft(state: StaveState) {
  return (
    state.composerMode !== "propose" &&
    state.composerMode !== "coordinate" &&
    state.composerMode !== "workspace" &&
    supportsAgentFeature(state, "steer") &&
    matchesRunningModel(state)
  );
}

export function supportsChatMemory(state: StaveState) {
  return supportsAgentFeature(state, "memory");
}

function localImage(state: StaveState, path: string) {
  return (
    !state.pendingAttachments.has(path) &&
    !path.startsWith("solir://") &&
    /\.(png|jpe?g|gif|webp)$/i.test(path)
  );
}

export function imageDelivery(state: StaveState) {
  if (state.composerAttachments.some((path) => /\.(bmp|tiff|heic)$/i.test(path))) return "path";
  if (state.composerAttachments.some((path) => localImage(state, path))) {
    const local = agentCapability(state, "localImageInput");
    if (local === CapabilityMode.FALLBACK) return "path";
    if (local !== CapabilityMode.NATIVE) return "unknown";
  }
  const mode = agentCapability(state, "imageInput");
  if (mode === CapabilityMode.NATIVE) return "native";
  if (mode !== CapabilityMode.FALLBACK) return "unknown";
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  if (selectedCapabilities(state, session)?.negotiatesImageInput) return "negotiated";
  return "path";
}

function selectable(
  s: import("@solir/protocol").SessionSummary | undefined
): s is import("@solir/protocol").SessionSummary {
  return !!s?.revision && !s.archived && !s.sshHostId && s.executionEnv !== "remote";
}
export function responseState(state: StaveState, id: string) {
  const session = state.sessions.find((s) => s.id === id);
  if (!selectable(session)) return "hidden";
  if (state.responsePicking[id]) return "picking";
  if (
    session.goal?.status === goalStatus.active ||
    state.pendingReceipts[id] ||
    state.streamingBySession[id] ||
    state.queuedBySession[id]?.length ||
    state.historyActions[id]
  )
    return "busy";
  return "ready";
}

export function canReceiveFollowUp(status: string) {
  return (
    status === turnStatus.accepted ||
    status === turnStatus.running ||
    status === turnStatus.waitingApproval
  );
}
