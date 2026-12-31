import { RESET_FILE_QUERIES } from "../state/toolViews";
import { refreshProjectFilesQuiet } from "./workspaceTree";
import { refreshDiffQuiet, requestWorkspaceDiff } from "./workspaceOpsRefresh";
import type { ScheduledHandle, StaveScheduler } from "../scheduler";
import {
  projectDestination,
  projectSelectionPanel,
  projectMainSession,
} from "../types/threadPanel";
import {
  ClefOp,
  CreateProjectRequestSchema,
  ListThreadsRequestSchema,
  ListThreadsResponseSchema,
  ProjectSchema,
  type StreamBlock,
} from "@solir/protocol";
import { mapDiffFile, mapSessionThread } from "../clef/catalogMappers";
import { mapProject } from "../clef/mappers";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import type { StaveState } from "../state/types";
import { resolveCliSelection } from "../state/cliSelection";
import { loadSessionBlocks } from "./sessionBlockLoader";
import { runWithErrorToast, type ControllerContext } from "./types";

export function createWorkspaceRefresh(scheduler: StaveScheduler) {
  let pending: ScheduledHandle | undefined;
  function schedule(context: ControllerContext, block: StreamBlock) {
    const { activeProjectId, activeSessionId, sessionViewKey } = context.store.getState();
    if (!activeProjectId || block.sessionId !== activeSessionId) return;
    if (block.streaming || block.meta?.isError || block.meta?.toolStatus !== "completed") return;
    pending?.cancel();
    pending = scheduler.schedule("workspaceRefresh", () => {
      if (context.store.getState().sessionViewKey !== sessionViewKey) return;
      void refreshDiffQuiet(context, activeProjectId, activeSessionId);
    });
  }
  function finish(context: ControllerContext, sessionId: string) {
    const state = context.store.getState();
    if (!state.activeProjectId) return;
    const active = sessionId === state.activeSessionId;
    if (active) pending?.cancel();
    const completed = state.sessions.find((s) => s.id === sessionId);
    if (active || completed?.projectId === state.activeProjectId)
      void refreshProjectWorkspace(context, state.activeProjectId, state.activeSessionId);
  }
  return { schedule, finish };
}

export async function refreshProjectWorkspace(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  if (!projectId) return;
  const before = ctx.store.getState();
  if (before.activeProjectId !== projectId || before.activeSessionId !== sessionId) return;
  const { sessionViewKey } = before;
  await runWithErrorToast(ctx, "Failed to load project workspace", async () => {
    const [diffRes, threadsRes] = await Promise.all([
      requestWorkspaceDiff(ctx, projectId, sessionId),
      ctx.clef.call({
        op: ClefOp.PROJECT_LIST_THREADS,
        reqSchema: ListThreadsRequestSchema,
        reqInit: { projectId },
        resSchema: ListThreadsResponseSchema,
      }),
      refreshProjectFilesQuiet(ctx, projectId),
    ]);

    if (ctx.store.getState().sessionViewKey !== sessionViewKey) return;
    const mappedThreads = threadsRes.threads.map(mapSessionThread);
    ctx.store.setState((s) => {
      const project = s.projects.find((p) => p.id === projectId);
      const mainId = project && projectMainSession(project, s.sessions)?.id;
      const nextThreads = { ...s.threadsBySession };
      if (sessionId) nextThreads[sessionId] = mappedThreads;
      if (mainId) nextThreads[mainId] = mappedThreads;
      return {
        diffs: diffRes.files.map(mapDiffFile),
        threadsBySession: nextThreads,
      };
    });
  });
}

function clearSelectedProjectState(prev: StaveState): Partial<StaveState> {
  const currentSess = prev.sessions.find((s) => s.id === prev.activeSessionId);
  let nextSessionId = prev.activeSessionId;
  if (currentSess?.projectId) {
    nextSessionId = prev.sessions.find((s) => !s.archived && !s.projectId)?.id ?? "";
  }
  return {
    activeProjectId: null,
    activeSessionId: nextSessionId,
    sidebarPinnedSessionId: null,
    projectOverview: null,
    isStreaming: Boolean(prev.streamingBySession[nextSessionId]),
    artifactRequest: undefined,
    diffs: [],
    files: [],
    ...RESET_FILE_QUERIES,
  };
}

export async function selectProject(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.select">
): Promise<void> {
  const prev = ctx.store.getState();
  if (!intent.projectId) {
    ctx.store.setState(clearSelectedProjectState(prev));
    return;
  }

  const projectId = intent.projectId;
  const target = projectDestination(prev, intent);
  if (!target) return;
  const { activeSessionId: nextSessionId, project, main } = target;
  const cliPatch = !main && resolveCliSelection(prev.clis, project.coordinatorCli);
  ctx.store.setState({
    activeProjectId: projectId,
    activeSessionId: nextSessionId,
    sidebarPinnedSessionId: null,
    projectOverview: null,
    isStreaming: Boolean(prev.streamingBySession[nextSessionId]),
    artifactRequest: undefined,
    activeTab: "chat",
    mobileDrawerOpen: false,
    ...cliPatch,
  });
  const selected = ctx.store.getState();
  if (selected.activeProjectId !== projectId || selected.activeSessionId !== nextSessionId) return;
  const panel = projectSelectionPanel(selected, intent);
  if (panel) ctx.store.setState(panel);
  await Promise.all([
    loadSessionBlocks(ctx, nextSessionId),
    refreshProjectWorkspace(ctx, projectId, nextSessionId),
  ]);
}

export async function inspectProject(ctx: ControllerContext, dir: string) {
  const revision = ctx.store.getState().projectDraftRevision + 1;
  ctx.store.setState({
    projectDraftRevision: revision,
    projectRootPreview: null,
    newProjectDir: dir,
  });
  if (!dir.trim()) return;
  await runWithErrorToast(ctx, "Unable to inspect workspace", async () => {
    const project = await ctx.clef.call({
      op: ClefOp.PROJECT_CREATE,
      reqSchema: CreateProjectRequestSchema,
      reqInit: { dir, inspectOnly: true },
      resSchema: ProjectSchema,
    });
    const current = ctx.store.getState();
    if (current.projectDraftRevision !== revision || current.newProjectDir !== dir) return;
    ctx.store.setState({
      projectRootPreview: {
        dir,
        root: project.dir,
        branch: project.branch,
        isGitRepo: project.isGitRepo,
      },
    });
  });
}

export async function createProject(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.create">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create workspace", async () => {
    const request = ctx.store.getState();
    const created = mapProject(
      await ctx.clef.call({
        op: ClefOp.PROJECT_CREATE,
        reqSchema: CreateProjectRequestSchema,
        reqInit: {
          name: intent.name,
          dir: intent.dir,
          coordinatorTool: intent.coordinatorCli,
          managedWorkspace: intent.managedWorkspace,
          initialGoal: intent.initialGoal,
        },
        resSchema: ProjectSchema,
      })
    );
    const prev = ctx.store.getState();
    const projects = [created, ...prev.projects.filter((p) => p.id !== created.id)];
    if (
      prev.projectDraftRevision !== request.projectDraftRevision ||
      prev.sessionViewKey !== request.sessionViewKey
    ) {
      ctx.store.setState({ projects });
      return;
    }
    const cliPatch = resolveCliSelection(prev.clis, created.coordinatorCli);
    const nextActiveSessionId = created.mainSessionId ?? "";
    ctx.store.setState({
      projects,
      projectDraftRevision: prev.projectDraftRevision + 1,
      projectCreatedFrom: { draft: request.projectDraftRevision, projectId: created.id },
      projectRootPreview: null,
      artifactRequest: undefined,
      projectOverview: null,
      activeProjectId: created.id,
      activeSessionId: nextActiveSessionId,
      isStreaming: Boolean(prev.streamingBySession[nextActiveSessionId]),
      activeTab: "chat",
      ...cliPatch,
      newProjectDialogOpen: false,
      newProjectName: "",
      newProjectDir: "",
      newProjectDirs: [],
    });
    if (created.mainSessionId) {
      await refreshProjectWorkspace(ctx, created.id, created.mainSessionId);
    }
  });
}
