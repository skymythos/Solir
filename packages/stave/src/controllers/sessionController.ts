import { restoreRuns } from "../clef/runProjection";
import { parseSessionSnapshot, restoreStreamBlocks } from "../clef/streamSnapshot";
import { restoredLocation } from "../state/draftStorage";
import { availableSession } from "../state/projectSessions";
import {
  BootstrapRequestSchema,
  BootstrapResponseSchema,
  ClefOp,
  MergeSessionRequestSchema,
  MergeSessionResponseSchema,
  type WorkspaceProject,
} from "@solir/protocol";
import type { ParsedBootstrapState } from "../clef/bootstrapMapper";
import { restorePinnedPanels } from "../state/restorePinnedPanels";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { StaveState } from "../state/types";
import {
  deleteProject,
  purgeArchivedSessions,
  setProjectArchived,
  setSessionArchived,
} from "./archiveHelpers";
import { resolveBootstrapCliPatch, resolveDraftSelection } from "../state/cliSelection";
import { requestSession, resolveBootstrapEnvPatch } from "./connectorSendHelper";
import { isLocalSession, projectWorkspaceRoot } from "../types/threadPanel";
import {
  addProjectDraftDir,
  pickProjectDirectory,
  removeProjectDraftDir,
  setProjectDraft,
} from "./projectDraftHelpers";
import {
  createProject,
  inspectProject,
  refreshProjectWorkspace,
  selectProject,
} from "./projectHelpers";
import {
  clearSelectedArtifact,
  deleteProjectArtifact,
  loadProjectArtifacts,
  readProjectArtifact,
} from "./projectArtifactsHelpers";
import { readProjectFile } from "./workspaceDocuments";
import { loadProjectMemory, saveProjectMemory } from "./projectMemoryHelpers";
import { handleSessionLoadBlocks, revertSession } from "./sessionRevertHelpers";
import {
  deleteSession,
  refreshActiveWorkspaceDiff,
  selectSession,
  stopSession,
} from "./sessionThreadHelpers";
import { createComputerUseHandlers } from "./sandboxController";
import { ALL_SYNC_TOPICS } from "./syncController";
import { runWithErrorToast, type ControllerContext } from "./types";

type CreateIntent = Parameters<ParsedIntentRegistry["session.create"]>[0];
type WorkspaceIntent = Parameters<ParsedIntentRegistry["session.workspace"]>[0];

function activeLocation(session: ParsedBootstrapState["sessions"][number] | undefined) {
  return { nextSessionId: session?.id ?? "", nextProjectId: session?.projectId ?? null };
}

function bootstrapFocus(ctx: ControllerContext, parsed: ParsedBootstrapState, current: StaveState) {
  const loc = restoredLocation(ctx.viewStorage);
  const preferred = loc?.sessionId ?? current.activeSessionId;
  const session = availableSession(parsed.sessions, parsed.projects, preferred);
  if (!loc || session?.id === preferred) return activeLocation(session);
  const project = parsed.projects.find((p) => p.id === loc.projectId && !p.archived);
  return {
    nextSessionId: restoredProjectSession(parsed, preferred, project?.mainSessionId),
    nextProjectId: project?.id ?? null,
  };
}

function restoredProjectSession(parsed: ParsedBootstrapState, preferred: string, mainId?: string) {
  if (!preferred || !mainId) return "";
  return parsed.sessions.find((s) => s.id === mainId && !s.archived)?.id ?? "";
}

async function runBootstrap(ctx: ControllerContext, restore: () => Promise<void>) {
  await runWithErrorToast(ctx, "Failed to connect to local daemon", async () => {
    const initialPolicy = ctx.store.getState().sandbox?.computerUse;
    const boot = await ctx.clef.call({
      op: ClefOp.SESSION_BOOTSTRAP,
      reqSchema: BootstrapRequestSchema,
      reqInit: {},
      resSchema: BootstrapResponseSchema,
    });
    const current = ctx.store.getState();
    const parsed = parseSessionSnapshot(boot, current);
    let sandbox = parsed.sandbox;
    if (current.sandbox && current.sandbox.computerUse !== initialPolicy)
      sandbox = { ...(sandbox ?? current.sandbox), computerUse: current.sandbox.computerUse };
    const { nextSessionId, nextProjectId } = bootstrapFocus(ctx, parsed, current);
    const cliPatch = resolveBootstrapCliPatch(parsed, current, nextSessionId, nextProjectId);
    ctx.store.setState({
      connected: true,
      runtimeMode: "live",
      ...parsed,
      sandbox,
      ...restoreRuns(parsed.sessions, nextSessionId, current.pendingReceipts),
      ...restoreStreamBlocks(current, parsed.sessions, boot.initialBlocks),
      ...cliPatch,
      ...resolveBootstrapEnvPatch(parsed, current, nextSessionId),
      activeSessionId: nextSessionId,
      activeProjectId: nextProjectId,
    });
    restorePinnedPanels(ctx.store, ctx.viewStorage);
    await restore();
    await ctx.sync.beginSyncHello(ALL_SYNC_TOPICS);
    if (nextProjectId) {
      await refreshProjectWorkspace(ctx, nextProjectId, nextSessionId);
    }
  });
}

function runCreateSession(ctx: ControllerContext, intent: CreateIntent) {
  const state = ctx.store.getState();
  const projectId = intent.projectId ?? null;
  const project = state.projects.find((p) => p.id === projectId && !p.archived);
  if (projectId && !project) return;
  ctx.store.setState({
    activeSessionId: "",
    activeProjectId: projectId,
    activeTab: "chat",
    projectOverview: null,
    sidebarPinnedSessionId: null,
    mobileDrawerOpen: false,
    isStreaming: false,
  });
  const draft = ctx.store.getState();
  if (draft.composerSending || draft.composerReview) return;
  ctx.store.setState({
    ...resolveDraftSelection(draft, intent.cli),
    composerRoleId: intent.agentProfileId ?? draft.composerRoleId,
    ...draftLocation(draft, intent, project),
  });
}

function draftLocation(draft: StaveState, intent: CreateIntent, project?: WorkspaceProject) {
  return {
    composerTargetEnv: intent.executionEnv ?? project?.executionEnv ?? draft.composerTargetEnv,
    composerTargetSshHostId: project?.sshHostId ?? draft.composerTargetSshHostId,
    composerTargetClusterId:
      intent.clusterId ?? project?.clusterId ?? draft.composerTargetClusterId,
  };
}

function workspaceRequest(ctx: ControllerContext, { projectId, target }: WorkspaceIntent) {
  const state = ctx.store.getState();
  const project = state.projects.find(
    (p) => p.id === projectId && isLocalSession(p) && !p.clusterId
  );
  const unavailable = ctx.i18n.t("web:workspaceMenu.unavailable");
  if (!project?.dir) throw new Error(unavailable);
  const toolId =
    (projectId === state.activeProjectId && state.selectedCli) || project.coordinatorCli;
  if ("branch" in target) {
    const title = target.branch.trim();
    if (!title || !project.isGitRepo) throw new Error(unavailable);
    return { projectId, toolId, title, workspaceBranch: title, useWorktree: true };
  }
  const location = { ...state, activeProjectId: projectId, activeSessionId: target.id };
  if (projectWorkspaceRoot(location)?.id !== target.id) throw new Error(unavailable);
  return { projectId, toolId, title: ctx.i18n.t("web:workspaceMenu.chat"), workspaceId: target.id };
}

function matchesWorkspace(
  state: StaveState,
  id: string,
  input: ReturnType<typeof workspaceRequest>
) {
  const location = { ...state, activeProjectId: input.projectId, activeSessionId: id };
  const root = projectWorkspaceRoot(location);
  if (!root) return false;
  if (input.workspaceId) return root.id === input.workspaceId && root.id !== id;
  return root.id === id && root.branch === input.workspaceBranch && !!root.worktreePath;
}

async function createWorkspaceSession(ctx: ControllerContext, intent: WorkspaceIntent) {
  const key = JSON.stringify(["workspace", intent.projectId]);
  if (ctx.pendingSessions.has(key)) return;
  const input = workspaceRequest(ctx, intent);
  const source = ctx.store.getState();
  let departed = false;
  const release = ctx.store.subscribe((next) => {
    departed ||=
      next.sessionViewKey !== source.sessionViewKey ||
      next.activeTab !== source.activeTab ||
      next.projectOverview !== source.projectOverview;
  });
  try {
    const chat = await requestSession(ctx, input, key, crypto.randomUUID());
    if (departed) return;
    if (!matchesWorkspace(ctx.store.getState(), chat.id, input))
      throw new Error(ctx.i18n.t("web:workspaceMenu.unavailable"));
    await selectSession(ctx, { kind: "session.select", sessionId: chat.id });
  } finally {
    release();
  }
}

export function createSessionHandlers(ctx: ControllerContext) {
  const { bootstrap, ...handlers } = createComputerUseHandlers(ctx);
  const loading = new Set<Promise<void>>();
  return {
    ...handlers,
    "session.bootstrap": () => {
      const load = ctx.sync.withBootstrapBarrier(() => runBootstrap(ctx, bootstrap()));
      loading.add(load);
      return load.finally(() => loading.delete(load));
    },
    "session.select": (intent) => selectSession(ctx, intent),
    "session.create": (intent) => runCreateSession(ctx, intent),
    "session.workspace": (intent) =>
      runWithErrorToast(ctx, ctx.i18n.t("web:workspaceMenu.failed"), () =>
        createWorkspaceSession(ctx, intent)
      ),
    "session.delete": (intent) => deleteSession(ctx, intent),
    "session.purgeArchived": (intent) => purgeArchivedSessions(ctx, intent),
    "session.mergeVerified": (intent) =>
      runWithErrorToast(ctx, "Could not merge verified changes", async () => {
        const result = await ctx.clef.call({
          op: ClefOp.SESSION_MERGE,
          reqSchema: MergeSessionRequestSchema,
          resSchema: MergeSessionResponseSchema,
          reqInit: {
            sessionId: intent.sessionId,
            verifiedCommit: intent.commit,
            verificationRunId: intent.verificationRunId,
          },
        });
        if (!result.merged) throw new Error(result.detail);
        await refreshActiveWorkspaceDiff(ctx);
      }),
    "session.setArchived": (intent) => setSessionArchived(ctx, intent),
    "session.stop": (intent) => stopSession(ctx, intent.sessionId),
    "session.revert": (intent) => revertSession(ctx, intent),
    "session.loadBlocks": (intent) => handleSessionLoadBlocks(ctx, intent),
    "workspace.refreshDiff": () => refreshActiveWorkspaceDiff(ctx),
    "project.setDraft": (intent) => setProjectDraft(ctx, intent),
    "project.addDraftDir": (intent) => addProjectDraftDir(ctx, intent),
    "project.removeDraftDir": (intent) => removeProjectDraftDir(ctx, intent),
    "project.pickDirectory": () => pickProjectDirectory(ctx),
    "project.select": (intent) => selectProject(ctx, intent),
    "project.readFile": (intent) => readProjectFile(ctx, intent),
    "project.inspect": (intent) => inspectProject(ctx, intent.dir),
    "project.create": async (intent) => {
      const revision = ctx.store.getState().projectDraftRevision;
      while (loading.size) await Promise.all(loading);
      if (revision === ctx.store.getState().projectDraftRevision) await createProject(ctx, intent);
    },
    "project.setArchived": (intent) => setProjectArchived(ctx, intent),
    "project.delete": (intent) => deleteProject(ctx, intent),
    "project.loadMemory": (intent) => loadProjectMemory(ctx, intent.projectId),
    "project.saveMemory": (intent) => saveProjectMemory(ctx, intent),
    "project.loadArtifacts": (intent) => loadProjectArtifacts(ctx, intent.projectId),
    "project.readArtifact": (intent) => readProjectArtifact(ctx, intent),
    "project.deleteArtifact": (intent) => deleteProjectArtifact(ctx, intent),
    "project.clearSelectedArtifact": () => clearSelectedArtifact(ctx),
  } satisfies Partial<ParsedIntentRegistry>;
}
