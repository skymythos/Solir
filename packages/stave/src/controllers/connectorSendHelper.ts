import {
  ClefOp,
  CreateSessionRequestSchema,
  PbExecutionEnvironment,
  SessionSchema,
  type ConnectorSnapshotSummary,
  type MessageInitShape,
  type SessionSummary,
  type ExecutionEnvironmentName,
} from "@solir/protocol";
import type { ParsedBootstrapState } from "../clef/bootstrapMapper";
import { updateSessionView } from "../state/sessionView";
import { removePanel, savePanel } from "../state/panelStorage";
import type { ComposerView } from "../state/viewTypes";
import { sessionViewKey } from "../state/projectSessions";
import { mapSession } from "../clef/mappers";
import { resolvedTargetLocation } from "../state/connectorSelectors";
import type { StaveState } from "../state/types";
import type { ControllerContext } from "./types";

const titleLength = 60;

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
  if (env === "ssh") return PbExecutionEnvironment.SSH;
  return PbExecutionEnvironment.LOCAL;
}

export function resolveBootstrapEnvPatch(
  parsed: ParsedBootstrapState,
  current: StaveState,
  nextSessionId: string
): Pick<StaveState, "composerTargetEnv" | "composerTargetClusterId" | "composerTargetSshHostId"> {
  const activeSess = parsed.sessions.find((s) => s.id === nextSessionId);
  return {
    composerTargetEnv: activeSess?.executionEnv ?? current.composerTargetEnv,
    composerTargetClusterId:
      activeSess?.clusterId || parsed.connector.activeClusterId || current.composerTargetClusterId,
    composerTargetSshHostId: activeSess?.sshHostId || current.composerTargetSshHostId,
  };
}

export function resolveCreateSessionEnvFields(
  prev: StaveState,
  explicitEnv: ExecutionEnvironmentName | undefined,
  explicitClusterId: string | undefined,
  projectId: string
): {
  readonly executionEnv: PbExecutionEnvironment;
  readonly clusterId: string;
  readonly sshHostId: string;
} {
  let env: ExecutionEnvironmentName = prev.composerTargetEnv;
  let sshHostId = prev.composerTargetSshHostId;
  if (explicitEnv) {
    env = explicitEnv;
  } else if (projectId) {
    const proj = prev.projects.find((p) => p.id === projectId);
    if (proj?.executionEnv) env = proj.executionEnv;
    if (proj?.sshHostId) sshHostId = proj.sshHostId;
  }
  const clusterId =
    explicitClusterId || prev.composerTargetClusterId || prev.connector.activeClusterId;
  if (env !== "ssh") {
    sshHostId = "";
  }
  return { executionEnv: toPbExecEnv(env), clusterId, sshHostId };
}

type SessionInput = MessageInitShape<typeof CreateSessionRequestSchema>;

async function createSession(
  ctx: ControllerContext,
  reqInit: SessionInput,
  idempotencyKey?: string
): Promise<SessionSummary> {
  const session = mapSession(
    await ctx.clef.call({
      op: ClefOp.SESSION_CREATE,
      reqSchema: CreateSessionRequestSchema,
      reqInit,
      idempotencyKey,
      resSchema: SessionSchema,
    })
  );
  if (!session.id) throw new Error("Session creation returned no ID");
  ctx.store.setState((s) => ({
    sessions: [session, ...s.sessions.filter((item) => item.id !== session.id)],
    loadedSessionIds: { ...s.loadedSessionIds, [session.id]: true },
  }));
  return session;
}

export function requestSession(
  ctx: ControllerContext,
  input: SessionInput,
  key?: string,
  creationKey?: string
) {
  if (!key) return createSession(ctx, input);
  const pending = ctx.pendingSessions.get(key);
  if (pending) return pending;
  const created = createSession(ctx, input, creationKey).finally(() =>
    ctx.pendingSessions.delete(key)
  );
  ctx.pendingSessions.set(key, created);
  return created;
}

function bindDraft(ctx: ControllerContext, source: string, created: SessionSummary) {
  const projectId = created.projectId ?? null;
  const project = ctx.store.getState().projects.find((p) => p.id === projectId);
  const key = sessionViewKey(created, project, created.id, projectId);
  ctx.store.setState((s) => {
    if (s.sessionViewKey === source)
      return {
        activeSessionId: created.id,
        activeProjectId: projectId,
        sessionViewKey: key,
        draftCreationKey: "",
      };
    const existing = s.backgroundViews.get(source);
    if (!existing) return s;
    const backgroundViews = new Map(s.backgroundViews);
    backgroundViews.delete(source);
    backgroundViews.set(key, { ...existing, activeSessionId: created.id, draftCreationKey: "" });
    if (ctx.viewStorage) savePanel(ctx.viewStorage, key, existing);
    return { backgroundViews };
  });
  if (ctx.viewStorage) removePanel(ctx.viewStorage, source);
  return key;
}

function resolveDraftView(state: StaveState, key: string) {
  if (key === state.sessionViewKey) {
    let projectId = "";
    if (!state.activeSessionId) projectId = state.activeProjectId ?? "";
    return { view: state, projectId };
  }
  const view = state.backgroundViews.get(key);
  if (!view) throw new Error("The original draft is no longer available");
  return { view, projectId: "" };
}

function needsNewSession(
  state: StaveState,
  view: ComposerView,
  location: ReturnType<typeof resolvedTargetLocation>
) {
  if (!view.activeSessionId) return true;
  if (view !== state) return false;
  const session = state.sessions.find((s) => s.id === view.activeSessionId);
  const { env, clusterId, sshHostId } = location;
  if (env !== (session?.executionEnv ?? "local")) return true;
  if (env === "ssh") return session?.sshHostId !== sshHostId;
  return env === "remote" && session?.clusterId !== clusterId;
}

function draftId(view: ComposerView) {
  return view.draftCreationKey || crypto.randomUUID();
}

export async function resolveComposerSession(ctx: ControllerContext, key: string, prompt: string) {
  const state = ctx.store.getState();
  const { view, projectId } = resolveDraftView(state, key);
  const sessionId = view.activeSessionId;
  const location = resolvedTargetLocation(state, view);
  if (!needsNewSession(state, view, location)) return { sessionId, key };
  const { env, clusterId } = location;
  let sshHostId = "";
  if (env === "ssh") {
    sshHostId = location.sshHostId;
    if (!sshHostId) throw new Error("No active SSH host selected");
  }
  if (env === "remote" && !clusterId) throw new Error("No active remote cluster selected");
  const creationKey = draftId(view);
  updateSessionView(ctx.store, key, () => ({ draftCreationKey: creationKey }));
  const created = await requestSession(
    ctx,
    {
      projectId,
      title: Array.from(prompt).slice(0, titleLength).join(""),
      agentProfileId: view.composerRoleId,
      toolId: view.selectedCli,
      model: view.selectedModel,
      effort: view.selectedEffort,
      executionEnv: toPbExecEnv(env),
      clusterId,
      sshHostId,
    },
    JSON.stringify([key, env, clusterId, sshHostId]),
    creationKey
  );
  if (!sessionId) return { sessionId: created.id, key: bindDraft(ctx, key, created) };
  const next = ctx.store.getState();
  if (next.sessionViewKey === key && next.composerDraftNonce === view.composerDraftNonce)
    ctx.store.setState({ activeSessionId: created.id, activeProjectId: created.projectId ?? null });
  return { sessionId: created.id, key };
}
