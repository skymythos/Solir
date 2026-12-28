import { restoreRuns } from "./syncTurnReducers";
import { restoredLocation } from "../state/draftStorage";
import { availableSession } from "../state/projectSessions";
import {
  BootstrapRequestSchema,
  BootstrapResponseSchema,
  ClefOp,
  MergeSessionRequestSchema,
  MergeSessionResponseSchema,
} from "@solir/protocol";
import { parseBootstrapState, type ParsedBootstrapState } from "../clef/bootstrapMapper";
import { restorePinnedPanels } from "./restorePinnedPanels";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { StaveState } from "../state/types";
import {
  deleteProject,
  purgeArchivedSessions,
  setProjectArchived,
  setSessionArchived,
} from "./archiveHelpers";
import {
  resolveCliSelection,
  newDraftRuntime,
  type CliSelectionPatch,
} from "../state/cliSelection";
import { resolveBootstrapEnvPatch } from "./connectorSendHelper";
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
import { ALL_SYNC_TOPICS } from "./syncController";
import { runWithErrorToast, type ControllerContext } from "./types";

type SessionHandlers = Pick<
  ParsedIntentRegistry,
  | "session.bootstrap"
  | "session.select"
  | "session.create"
  | "session.delete"
  | "session.purgeArchived"
  | "session.mergeVerified"
  | "session.setArchived"
  | "session.stop"
  | "session.revert"
  | "session.loadBlocks"
  | "workspace.refreshDiff"
  | "project.setDraft"
  | "project.addDraftDir"
  | "project.removeDraftDir"
  | "project.pickDirectory"
  | "project.select"
  | "project.readFile"
  | "project.create"
  | "project.inspect"
  | "project.setArchived"
  | "project.delete"
  | "project.loadMemory"
  | "project.saveMemory"
  | "project.loadArtifacts"
  | "project.readArtifact"
  | "project.deleteArtifact"
  | "project.clearSelectedArtifact"
>;

function resolveBootstrapCliPatch(
  parsed: ParsedBootstrapState,
  current: StaveState,
  nextSessionId: string,
  nextProjectId: string | null
): Partial<CliSelectionPatch> {
  const activeSess = parsed.sessions.find((s) => s.id === nextSessionId);
  if (
    activeSess &&
    nextSessionId === current.activeSessionId &&
    nextProjectId === current.activeProjectId &&
    parsed.clis.some((cli) => cli.id === current.selectedCli && cli.found && cli.enabled)
  )
    return {};
  if (activeSess?.cli) {
    return resolveCliSelection(parsed.clis, activeSess.cli, activeSess) ?? {};
  }
  if (parsed.clis.length === 0) return {};
  return (
    resolveCliSelection(
      parsed.clis,
      newDraftRuntime({ ...parsed, selectedCli: current.selectedCli }, nextProjectId)
    ) ?? {}
  );
}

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

async function runBootstrap(ctx: ControllerContext): Promise<void> {
  await runWithErrorToast(ctx, "Failed to connect to local daemon", async () => {
    const boot = await ctx.clef.call({
      op: ClefOp.SESSION_BOOTSTRAP,
      reqSchema: BootstrapRequestSchema,
      reqInit: {},
      resSchema: BootstrapResponseSchema,
    });
    const parsed = parseBootstrapState(boot);
    const current = ctx.store.getState();
    const { nextSessionId, nextProjectId } = bootstrapFocus(ctx, parsed, current);
    const cliPatch = resolveBootstrapCliPatch(parsed, current, nextSessionId, nextProjectId);
    ctx.store.setState({
      connected: true,
      runtimeMode: "live",
      ...parsed,
      ...restoreRuns(parsed.sessions, nextSessionId, current.pendingReceipts),
      ...cliPatch,
      ...resolveBootstrapEnvPatch(parsed, current, nextSessionId),
      activeSessionId: nextSessionId,
      activeProjectId: nextProjectId,
    });
    restorePinnedPanels(ctx);
    const hostCua = ctx.native.desktop.computerUse;
    if (hostCua) {
      let hostStatus = await hostCua.status();
      if (parsed.sandbox?.computerUse.enabled) {
        hostStatus = await hostCua.setEnabled(true);
      }
      ctx.store.setState({ computerUseHost: hostStatus });
    }
    await ctx.sync.beginSyncHello(ALL_SYNC_TOPICS);
    if (nextProjectId) {
      await refreshProjectWorkspace(ctx, nextProjectId, nextSessionId);
    }
  });
}

function runCreateSession(
  ctx: ControllerContext,
  intent: Parameters<SessionHandlers["session.create"]>[0]
) {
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
  setDraftRuntime(ctx, intent, project);
}

function setDraftRuntime(
  ctx: ControllerContext,
  intent: Parameters<SessionHandlers["session.create"]>[0],
  project?: StaveState["projects"][number]
) {
  const draft = ctx.store.getState();
  if (draft.composerSending || draft.composerReview) return;
  ctx.store.setState({
    ...resolveCliSelection(draft.clis, intent.cli),
    composerRoleId: intent.agentProfileId ?? draft.composerRoleId,
    ...draftLocation(draft, intent, project),
  });
}

function draftLocation(
  draft: StaveState,
  intent: Parameters<SessionHandlers["session.create"]>[0],
  project?: StaveState["projects"][number]
) {
  return {
    composerTargetEnv: intent.executionEnv ?? project?.executionEnv ?? draft.composerTargetEnv,
    composerTargetSshHostId: project?.sshHostId ?? draft.composerTargetSshHostId,
    composerTargetClusterId:
      intent.clusterId ?? project?.clusterId ?? draft.composerTargetClusterId,
  };
}

export function createSessionHandlers(ctx: ControllerContext): SessionHandlers {
  return {
    "session.bootstrap": () => runBootstrap(ctx),
    "session.select": (intent) => selectSession(ctx, intent),
    "session.create": (intent) => runCreateSession(ctx, intent),
    "session.delete": (intent) => deleteSession(ctx, intent),
    "session.purgeArchived": (intent) => purgeArchivedSessions(ctx, intent),
    "session.mergeVerified": (intent) =>
      runWithErrorToast(ctx, "Could not merge verified changes", async () => {
        const result = await ctx.clef.call({
          op: ClefOp.SESSION_MERGE,
          reqSchema: MergeSessionRequestSchema,
          resSchema: MergeSessionResponseSchema,
          reqInit: { sessionId: intent.sessionId, verifiedCommit: intent.commit },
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
    "project.create": (intent) => createProject(ctx, intent),
    "project.setArchived": (intent) => setProjectArchived(ctx, intent),
    "project.delete": (intent) => deleteProject(ctx, intent),
    "project.loadMemory": (intent) => loadProjectMemory(ctx, intent.projectId),
    "project.saveMemory": (intent) => saveProjectMemory(ctx, intent),
    "project.loadArtifacts": (intent) => loadProjectArtifacts(ctx, intent.projectId),
    "project.readArtifact": (intent) => readProjectArtifact(ctx, intent),
    "project.deleteArtifact": (intent) => deleteProjectArtifact(ctx, intent),
    "project.clearSelectedArtifact": () => clearSelectedArtifact(ctx),
  };
}
