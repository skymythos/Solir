import type { CoordinationLimits, CoordinationSettingsResponse } from "@solir/protocol";
import type { CoordinationOverrides } from "./workbench";
import { localProjectMain, type ProjectLocation } from "./threadPanel";

const defaultStarts = 2;
const defaultConcurrency = 6;
const defaultSuggestions = 4;
const defaultRepairs = 2;

export type CoordinationSnapshot = CoordinationSettingsResponse & {
  readonly effective: Required<CoordinationOverrides>;
  readonly ceiling: Required<CoordinationOverrides>;
  readonly inherited: Required<CoordinationOverrides>;
};

export interface CoordinationRequest {
  readonly projectId: string;
  readonly action: "refresh" | "save" | "resolve" | "mode" | "threads";
  readonly status: "pending" | "ready" | "failed";
  readonly conflict?: boolean;
}

interface ProjectPolicy {
  readonly activeProjectId: string | null;
  readonly coordinationSettings?: CoordinationSnapshot;
  readonly coordinationRequest?: CoordinationRequest;
}

interface ExecutionState extends ProjectPolicy, ProjectLocation {
  readonly capabilities: { readonly supportsLocalPty: boolean };
  readonly connected: boolean;
  readonly composerMode: string;
}

export function projectCapacity(settings: CoordinationSettingsResponse | undefined) {
  const policy: Partial<CoordinationLimits> = settings?.effective ?? {};
  const available = Math.max(
    0,
    (policy.concurrency ?? defaultConcurrency) - (settings?.active ?? 0)
  );
  const limit = Math.min(
    policy.starts ?? defaultStarts,
    policy.suggestions ?? defaultSuggestions,
    available
  );
  return { limit, available, repairs: policy.repairs ?? defaultRepairs };
}

export function currentCoordination(state: ProjectPolicy) {
  if (state.coordinationSettings?.projectId === state.activeProjectId)
    return state.coordinationSettings;
}

export function firstCoordinationRead(state: ProjectPolicy) {
  const request = state.coordinationRequest;
  if (!request || request.projectId !== state.activeProjectId) return false;
  return request.status === "pending" && !currentCoordination(state);
}

export function projectExecutionMode(state: ExecutionState) {
  if (!state.capabilities.supportsLocalPty || !localProjectMain(state)) return;
  if (state.coordinationRequest?.status === "failed") return;
  const snapshot = currentCoordination(state);
  if (snapshot?.inheritedManual === undefined) return;
  if (snapshot.manual ?? snapshot.inheritedManual) return "propose";
  return "coordinate";
}

export function automaticRevision(state: ExecutionState) {
  if (!state.connected || state.composerMode !== "coordinate") return;
  if (projectExecutionMode(state) !== "coordinate") return;
  const request = state.coordinationRequest;
  if (request?.projectId !== state.activeProjectId || request?.status !== "ready") return;
  return currentCoordination(state)?.revision;
}

function usesProjectMode(state: ExecutionState) {
  if (!["workspace", "coordinate", "propose"].includes(state.composerMode)) return false;
  return state.capabilities.supportsLocalPty && !!localProjectMain(state);
}

export function projectModeSettled(state: ExecutionState) {
  const request = state.coordinationRequest;
  if (request?.projectId !== state.activeProjectId || request.status === "pending") return false;
  return usesProjectMode(state);
}

export function projectModePending(state: ExecutionState) {
  if (!usesProjectMode(state)) return false;
  const request = state.coordinationRequest;
  if (request?.projectId !== state.activeProjectId) return true;
  return (
    request?.status === "pending" && (request.action === "mode" || !currentCoordination(state))
  );
}
