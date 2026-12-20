import {
  ClefOp,
  ConnectorRefreshRemoteRequestSchema,
  ConnectorRefreshRemoteResponseSchema,
  CreateSessionRequestSchema,
  PbExecutionEnvironment,
  ProjectSchema,
  RemoteProjectCreateRequestSchema,
  RemoteThreadCreateRequestSchema,
  SessionSchema,
  type ExecutionEnvironmentName,
} from "@solir/protocol";
import { mapConnectorSnapshot } from "../clef/connectorMappers";
import { mapProject, mapSession } from "../clef/mappers";
import type { ParsedIntentRegistry } from "../intents";
import { resolvedTargetLocation } from "../state/store";
import { applyConnectorState, resolveTargetCluster } from "./connectorSendHelper";
import { runWithErrorToast, type ControllerContext } from "./types";

type RemoteHandlers = Pick<
  ParsedIntentRegistry,
  | "connector.refreshRemote"
  | "connector.startOppositeEnvSession"
  | "remote.projectCreate"
  | "remote.threadCreate"
>;

function flipExecutionEnv(env: ExecutionEnvironmentName): "local" | "remote" {
  if (env === "remote") return "local";
  return "remote";
}

async function handleRefreshRemote(
  ctx: ControllerContext,
  intent: Parameters<RemoteHandlers["connector.refreshRemote"]>[0]
): Promise<void> {
  const page = intent.page ?? 1;
  ctx.store.setState({ connectorRemoteLoading: true, connectorRemoteError: null });
  try {
    const state = ctx.store.getState();
    const clusterId = resolveTargetCluster(state, intent.clusterId);
    if (!clusterId) return;
    const res = await ctx.clef.call({
      op: ClefOp.CONNECTOR_REMOTE_REFRESH,
      reqSchema: ConnectorRefreshRemoteRequestSchema,
      reqInit: { clusterId, page, size: 40 },
      resSchema: ConnectorRefreshRemoteResponseSchema,
    });
    if (res.connector) {
      applyConnectorState(ctx, mapConnectorSnapshot(res.connector));
    }
    ctx.store.setState({
      connectorRemotePage: res.page,
      connectorRemoteHasMore: res.hasMore,
    });
  } catch (err) {
    ctx.store.setState({ connectorRemoteError: String(err) });
  } finally {
    ctx.store.setState({ connectorRemoteLoading: false });
  }
}

async function handleOppositeEnvSession(ctx: ControllerContext): Promise<void> {
  const state = ctx.store.getState();
  const current = resolvedTargetLocation(state);
  const nextEnv = flipExecutionEnv(current.env);
  let execEnv = PbExecutionEnvironment.LOCAL;
  if (nextEnv === "remote") {
    execEnv = PbExecutionEnvironment.REMOTE;
  }
  const clusterId = resolveTargetCluster(state, current.clusterId);
  if (nextEnv === "remote" && !clusterId) {
    ctx.store.setState({ quickPairModalOpen: true });
    return;
  }
  await runWithErrorToast(ctx, "Failed to start session", async () => {
    const created = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_CREATE,
        reqSchema: CreateSessionRequestSchema,
        reqInit: {
          title: "",
          projectId: "",
          toolId: state.selectedCli,
          agentProfileId: "",
          parentSessionId: "",
          useWorktree: false,
          executionEnv: execEnv,
          clusterId,
        },
        resSchema: SessionSchema,
      })
    );
    ctx.store.setState((s) => ({
      sessions: [created, ...s.sessions.filter((it) => it.id !== created.id)],
      activeSessionId: created.id,
      activeProjectId: null,
      activeTab: "chat",
      composerTargetEnv: nextEnv,
      composerTargetClusterId: clusterId,
      blockIdsBySession: { ...s.blockIdsBySession, [created.id]: [] },
      blockDescriptorsBySession: { ...s.blockDescriptorsBySession, [created.id]: [] },
      loadedSessionIds: { ...s.loadedSessionIds, [created.id]: true },
    }));
  });
}

async function handleRemoteProjectCreate(
  ctx: ControllerContext,
  intent: Parameters<RemoteHandlers["remote.projectCreate"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create remote project", async () => {
    const state = ctx.store.getState();
    const clusterId = resolveTargetCluster(state, intent.clusterId);
    const pb = await ctx.clef.call({
      op: ClefOp.REMOTE_PROJECT_CREATE,
      reqSchema: RemoteProjectCreateRequestSchema,
      reqInit: {
        clusterId,
        name: intent.name,
        instructions: intent.instructions ?? "",
        localDirectoryIds: [...(intent.localDirectoryIds ?? [])],
      },
      resSchema: ProjectSchema,
    });
    const proj = mapProject(pb);
    ctx.store.setState((s) => ({
      projects: [proj, ...s.projects.filter((p) => p.id !== proj.id)],
      activeProjectId: proj.id,
    }));
  });
}

async function handleRemoteThreadCreate(
  ctx: ControllerContext,
  intent: Parameters<RemoteHandlers["remote.threadCreate"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create remote thread", async () => {
    const state = ctx.store.getState();
    const clusterId = resolveTargetCluster(state, intent.clusterId);
    const pb = await ctx.clef.call({
      op: ClefOp.REMOTE_THREAD_CREATE,
      reqSchema: RemoteThreadCreateRequestSchema,
      reqInit: {
        clusterId,
        projectId: intent.projectId,
        parentSessionId: intent.parentSessionId,
        title: intent.title,
        objective: intent.objective,
      },
      resSchema: SessionSchema,
    });
    const sess = mapSession(pb);
    ctx.store.setState((s) => ({
      sessions: [sess, ...s.sessions.filter((it) => it.id !== sess.id)],
      activeSessionId: sess.id,
      activeProjectId: sess.projectId ?? s.activeProjectId,
      activeTab: "chat",
    }));
  });
}

export function createConnectorRemoteHandlers(ctx: ControllerContext): RemoteHandlers {
  return {
    "connector.refreshRemote": (i) => handleRefreshRemote(ctx, i),
    "connector.startOppositeEnvSession": () => handleOppositeEnvSession(ctx),
    "remote.projectCreate": (i) => handleRemoteProjectCreate(ctx, i),
    "remote.threadCreate": (i) => handleRemoteThreadCreate(ctx, i),
  };
}
