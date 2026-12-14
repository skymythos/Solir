import {
  ClefOp,
  CreateSessionRequestSchema,
  PbExecutionEnvironment,
  SessionSchema,
  type ConnectorSnapshotSummary,
  type ExecutionEnvironmentName,
  type SessionSummary,
} from "@solir/protocol";
import type { ParsedBootstrapState } from "../clef/bootstrapMapper";
import { mapSession } from "../clef/mappers";
import { isSessionLocationPinned, type StaveState } from "../state/store";
import type { ControllerContext } from "./types";

export function applyConnectorState(ctx: ControllerContext, snap: ConnectorSnapshotSummary): void {
  ctx.store.setState((s) => ({
    connector: snap,
    composerTargetClusterId: s.composerTargetClusterId || snap.activeClusterId,
  }));
}

export function resolveTargetCluster(state: StaveState, explicit?: string): string {
  if (explicit) return explicit;
  return state.connector.activeClusterId;
}

function toPbExecEnv(env: ExecutionEnvironmentName): PbExecutionEnvironment {
  if (env === "remote") return PbExecutionEnvironment.REMOTE;
  return PbExecutionEnvironment.LOCAL;
}

export function resolveBootstrapEnvPatch(
  parsed: ParsedBootstrapState,
  current: StaveState,
  nextSessionId: string
): Pick<StaveState, "composerTargetEnv" | "composerTargetClusterId"> {
  const activeSess = parsed.sessions.find((s) => s.id === nextSessionId);
  return {
    composerTargetEnv: activeSess?.executionEnv ?? current.composerTargetEnv,
    composerTargetClusterId:
      activeSess?.clusterId || parsed.connector.activeClusterId || current.composerTargetClusterId,
  };
}

export function resolveSelectEnvPatch(
  prev: StaveState,
  targetSession: SessionSummary | undefined
): Pick<StaveState, "composerTargetEnv" | "composerTargetClusterId"> {
  return {
    composerTargetEnv: targetSession?.executionEnv ?? prev.composerTargetEnv,
    composerTargetClusterId: targetSession?.clusterId || prev.composerTargetClusterId,
  };
}

export function resolveCreateSessionEnvFields(
  prev: StaveState,
  explicitEnv: ExecutionEnvironmentName | undefined,
  explicitClusterId: string | undefined,
  projectId: string
): { readonly executionEnv: PbExecutionEnvironment; readonly clusterId: string } {
  let env: ExecutionEnvironmentName = prev.composerTargetEnv;
  if (explicitEnv) {
    env = explicitEnv;
  } else if (projectId) {
    const proj = prev.projects.find((p) => p.id === projectId);
    if (proj?.executionEnv) env = proj.executionEnv;
  }
  const clusterId =
    explicitClusterId || prev.composerTargetClusterId || prev.connector.activeClusterId;
  return { executionEnv: toPbExecEnv(env), clusterId };
}

export async function resolveSessionIdForSend(
  ctx: ControllerContext,
  requestedSessionId: string
): Promise<string> {
  const prev = ctx.store.getState();
  const existing = prev.sessions.find((s) => s.id === requestedSessionId);
  const currentEnv = existing?.executionEnv ?? "local";
  if (isSessionLocationPinned(prev) || prev.composerTargetEnv === currentEnv) {
    return requestedSessionId;
  }
  const clusterId = prev.composerTargetClusterId || prev.connector.activeClusterId;
  if (prev.composerTargetEnv === "remote" && !clusterId) {
    throw new Error("No active remote cluster selected");
  }
  const created = mapSession(
    await ctx.clef.call({
      op: ClefOp.SESSION_CREATE,
      reqSchema: CreateSessionRequestSchema,
      reqInit: {
        title: "",
        projectId: "",
        toolId: prev.selectedCli,
        agentProfileId: "",
        parentSessionId: "",
        useWorktree: false,
        executionEnv: toPbExecEnv(prev.composerTargetEnv),
        clusterId,
      },
      resSchema: SessionSchema,
    })
  );
  ctx.store.setState((s) => ({
    sessions: [created, ...s.sessions.filter((it) => it.id !== created.id)],
    activeSessionId: created.id,
    activeProjectId: created.projectId ?? null,
    blockIdsBySession: { ...s.blockIdsBySession, [created.id]: [] },
    blockDescriptorsBySession: { ...s.blockDescriptorsBySession, [created.id]: [] },
    loadedSessionIds: { ...s.loadedSessionIds, [created.id]: true },
  }));
  return created.id;
}
