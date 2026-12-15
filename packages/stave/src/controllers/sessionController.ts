import {
  BootstrapRequestSchema,
  BootstrapResponseSchema,
  ClefOp,
  CreateSessionRequestSchema,
  SessionSchema,
} from "@solir/protocol";
import {
  parseBootstrapState,
  resolveActiveSessionId,
  type ParsedBootstrapState,
} from "../clef/bootstrapMapper";
import { mapSession } from "../clef/mappers";
import type { ParsedIntentRegistry } from "../intents";
import { evictPassiveSessionBlocks, touchLruOrder, type StaveState } from "../state/store";
import {
  deleteProject,
  purgeArchivedSessions,
  setProjectArchived,
  setSessionArchived,
} from "./archiveHelpers";
import { resolveCliSelection, type CliSelectionPatch } from "./cliSelection";
import { resolveBootstrapEnvPatch, resolveCreateSessionEnvFields } from "./connectorSendHelper";
import {
  addProjectDraftDir,
  pickProjectDirectory,
  removeProjectDraftDir,
  setProjectDraft,
} from "./projectDraftHelpers";
import { createProject, refreshProjectWorkspace, selectProject } from "./projectHelpers";
import {
  clearSelectedArtifact,
  deleteProjectArtifact,
  loadProjectArtifacts,
  readProjectArtifact,
  readProjectFile,
} from "./projectArtifactsHelpers";
import { loadProjectMemory, saveProjectMemory } from "./projectMemoryHelpers";
import { handleSessionLoadBlocks, revertSession } from "./sessionRevertHelpers";
import {
  deleteSession,
  forkSession,
  keepOrClearProjectItems,
  mergeSession,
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
  | "session.setArchived"
  | "session.stop"
  | "session.fork"
  | "session.merge"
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
  | "project.setArchived"
  | "project.delete"
  | "project.loadMemory"
  | "project.saveMemory"
  | "project.loadArtifacts"
  | "project.readArtifact"
  | "project.deleteArtifact"
  | "project.clearSelectedArtifact"
>;

function resolveFallbackCliId(
  clis: ParsedBootstrapState["clis"],
  currentCli: string
): string | undefined {
  if (clis.some((c) => c.id === currentCli)) return currentCli;
  return clis[0]?.id;
}

function resolveBootstrapCliPatch(
  parsed: ParsedBootstrapState,
  current: StaveState,
  nextSessionId: string
): Partial<CliSelectionPatch> {
  const activeSess = parsed.sessions.find((s) => s.id === nextSessionId);
  if (activeSess?.cli) {
    return (
      resolveCliSelection(parsed.clis, activeSess.cli, activeSess.model, activeSess.effort) ?? {}
    );
  }
  const activeProject = parsed.projects.find((p) => p.id === current.activeProjectId);
  if (activeProject?.coordinatorCli) {
    return resolveCliSelection(parsed.clis, activeProject.coordinatorCli) ?? {};
  }
  if (parsed.clis.length === 0) return {};
  return (
    resolveCliSelection(parsed.clis, resolveFallbackCliId(parsed.clis, current.selectedCli)) ?? {}
  );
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
    const nextSessionId = resolveActiveSessionId(parsed.sessions, current.activeSessionId);
    const cliPatch = resolveBootstrapCliPatch(parsed, current, nextSessionId);
    const activeSess = parsed.sessions.find((s) => s.id === nextSessionId);
    const nextProjectId = activeSess?.projectId ?? current.activeProjectId;
    ctx.store.setState({
      connected: true,
      runtimeMode: "live",
      ...parsed,
      ...cliPatch,
      ...resolveBootstrapEnvPatch(parsed, current, nextSessionId),
      activeSessionId: nextSessionId,
      activeProjectId: nextProjectId,
    });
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

function nextSessionLocks(
  locks: Readonly<Record<string, true>>,
  sessionId: string,
  shouldLock: boolean
): Readonly<Record<string, true>> {
  if (!shouldLock) return locks;
  return { ...locks, [sessionId]: true };
}

function resolveSessionToolId(
  prev: StaveState,
  intentCli: string | undefined,
  projectId: string
): string {
  if (intentCli) return intentCli;
  if (!projectId) return prev.selectedCli;
  const targetProject = prev.projects.find((p) => p.id === projectId);
  const projectPatch = resolveCliSelection(prev.clis, targetProject?.coordinatorCli);
  return projectPatch?.selectedCli ?? prev.selectedCli;
}

async function runCreateSession(
  ctx: ControllerContext,
  intent: Parameters<SessionHandlers["session.create"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create session", async () => {
    const prev = ctx.store.getState();
    const projectId = intent.projectId ?? "";
    const toolId = resolveSessionToolId(prev, intent.cli, projectId);
    const envFields = resolveCreateSessionEnvFields(
      prev,
      intent.executionEnv,
      intent.clusterId,
      projectId
    );
    const created = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_CREATE,
        reqSchema: CreateSessionRequestSchema,
        reqInit: {
          title: intent.title,
          projectId,
          toolId,
          agentProfileId: intent.agentProfileId ?? "",
          parentSessionId: intent.parentSessionId ?? "",
          useWorktree: intent.useWorktree,
          ...envFields,
        },
        resSchema: SessionSchema,
      })
    );
    const createdPatch = resolveCliSelection(prev.clis, created.cli);
    const nextLocks = nextSessionLocks(prev.cliLockedBySession, created.id, Boolean(intent.cli));
    const nextProjectId = created.projectId ?? null;
    ctx.store.setState((s) => {
      const intermediate: StaveState = {
        ...s,
        sessions: [created, ...s.sessions.filter((it) => it.id !== created.id)],
        activeSessionId: created.id,
        activeProjectId: nextProjectId,
        isStreaming: Boolean(s.streamingBySession[created.id]),
        ...createdPatch,
        cliLockedBySession: nextLocks,
        activeTab: "chat",
        activeDestination: "home",
        mobileDrawerOpen: false,
        blockIdsBySession: { ...s.blockIdsBySession, [created.id]: [] },
        blockDescriptorsBySession: { ...s.blockDescriptorsBySession, [created.id]: [] },
        loadedSessionIds: { ...s.loadedSessionIds, [created.id]: true },
        sessionBlockLruOrder: touchLruOrder(s.sessionBlockLruOrder, created.id),
        diffs: keepOrClearProjectItems(nextProjectId, s.diffs),
        files: keepOrClearProjectItems(nextProjectId, s.files),
      };
      return { ...intermediate, ...evictPassiveSessionBlocks(intermediate, created.id) };
    });
    ctx.showToast(`Created session "${created.title}"`);
    if (nextProjectId) {
      await refreshProjectWorkspace(ctx, nextProjectId, created.id);
    }
  });
}

export function createSessionHandlers(ctx: ControllerContext): SessionHandlers {
  return {
    "session.bootstrap": () => runBootstrap(ctx),
    "session.select": (intent) => selectSession(ctx, intent),
    "session.create": (intent) => runCreateSession(ctx, intent),
    "session.delete": (intent) => deleteSession(ctx, intent),
    "session.purgeArchived": (intent) => purgeArchivedSessions(ctx, intent),
    "session.setArchived": (intent) => setSessionArchived(ctx, intent),
    "session.stop": (intent) => stopSession(ctx, intent),
    "session.fork": (intent) => forkSession(ctx, intent),
    "session.merge": (intent) => mergeSession(ctx, intent),
    "session.revert": (intent) => revertSession(ctx, intent),
    "session.loadBlocks": (intent) => handleSessionLoadBlocks(ctx, intent),
    "workspace.refreshDiff": () => refreshActiveWorkspaceDiff(ctx),
    "project.setDraft": (intent) => setProjectDraft(ctx, intent),
    "project.addDraftDir": (intent) => addProjectDraftDir(ctx, intent),
    "project.removeDraftDir": (intent) => removeProjectDraftDir(ctx, intent),
    "project.pickDirectory": () => pickProjectDirectory(ctx),
    "project.select": (intent) => selectProject(ctx, intent),
    "project.readFile": (intent) => readProjectFile(ctx, intent),
    "project.create": (intent) => createProject(ctx, intent),
    "project.setArchived": (intent) => setProjectArchived(ctx, intent),
    "project.delete": (intent) => deleteProject(ctx, intent),
    "project.loadMemory": (intent) => loadProjectMemory(ctx, intent),
    "project.saveMemory": (intent) => saveProjectMemory(ctx, intent),
    "project.loadArtifacts": (intent) => loadProjectArtifacts(ctx, intent),
    "project.readArtifact": (intent) => readProjectArtifact(ctx, intent),
    "project.deleteArtifact": (intent) => deleteProjectArtifact(ctx, intent),
    "project.clearSelectedArtifact": () => clearSelectedArtifact(ctx),
  };
}
