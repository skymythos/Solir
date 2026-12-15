import {
  ClefOp,
  CreateProjectRequestSchema,
  ListFilesRequestSchema,
  ListFilesResponseSchema,
  ListThreadsRequestSchema,
  ListThreadsResponseSchema,
  ProjectDiffRequestSchema,
  ProjectDiffResponseSchema,
  ProjectSchema,
  type SessionSummary,
  type WorkspaceProject,
} from "@solir/protocol";
import { mapSessionThread } from "../clef/catalogMappers";
import { mapProject } from "../clef/mappers";
import type { ParsedIntentByKind } from "../intents";
import type { StaveState } from "../state/store";
import { INITIAL_SELECTED_FILE_OPS_STATE } from "../state/workspaceOpsState";
import { resolveCliSelection } from "./cliSelection";
import { resetArtifactSelectionPatch } from "./projectArtifactsHelpers";
import { refreshProjectKnowledge } from "./projectMemoryHelpers";
import { loadSessionBlocksIfNeeded } from "./sessionBlockLoader";
import { runWithErrorToast, type ControllerContext } from "./types";

function mapFileKind(isDir: boolean): "directory" | "file" {
  if (isDir) return "directory";
  return "file";
}

export function findProjectMainSessionId(
  projects: readonly WorkspaceProject[],
  sessions: readonly SessionSummary[],
  projectId: string
): string {
  const activeSessions = sessions.filter((s) => !s.archived && s.projectId === projectId);
  const project = projects.find((p) => p.id === projectId);
  if (project?.mainSessionId && activeSessions.some((s) => s.id === project.mainSessionId)) {
    return project.mainSessionId;
  }
  const root = activeSessions.find((s) => !s.parentSessionId);
  if (root) return root.id;
  return activeSessions[0]?.id ?? "";
}

export async function refreshProjectWorkspace(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string
): Promise<void> {
  if (!projectId) return;
  await runWithErrorToast(ctx, "Failed to load project workspace", async () => {
    const [diffRes, filesRes, threadsRes] = await Promise.all([
      ctx.clef.call({
        op: ClefOp.PROJECT_DIFF,
        reqSchema: ProjectDiffRequestSchema,
        reqInit: { projectId, sessionId },
        resSchema: ProjectDiffResponseSchema,
      }),
      ctx.clef.call({
        op: ClefOp.PROJECT_LIST_FILES,
        reqSchema: ListFilesRequestSchema,
        reqInit: { projectId, relPath: "" },
        resSchema: ListFilesResponseSchema,
      }),
      ctx.clef.call({
        op: ClefOp.PROJECT_LIST_THREADS,
        reqSchema: ListThreadsRequestSchema,
        reqInit: { projectId },
        resSchema: ListThreadsResponseSchema,
      }),
    ]);

    const mappedThreads = threadsRes.threads.map(mapSessionThread);
    ctx.store.setState((s) => {
      const mainId = findProjectMainSessionId(s.projects, s.sessions, projectId);
      const nextThreads = { ...s.threadsBySession };
      if (sessionId) nextThreads[sessionId] = mappedThreads;
      if (mainId) nextThreads[mainId] = mappedThreads;
      return {
        diffs: diffRes.files.map((f) => ({
          path: f.path,
          added: f.added,
          deleted: f.deleted,
          patch: f.patch,
        })),
        files: filesRes.files.map((f) => ({
          path: f.path,
          name: f.name,
          kind: mapFileKind(f.isDir),
          size: Number(f.size),
          language: f.language || undefined,
        })),
        threadsBySession: nextThreads,
      };
    });
  });
  void refreshProjectKnowledge(ctx, projectId);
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
    isStreaming: Boolean(prev.streamingBySession[nextSessionId]),
    selectedFilePath: null,
    selectedFileContent: null,
    ...INITIAL_SELECTED_FILE_OPS_STATE,
    selectedFileLoading: false,
    selectedFileError: null,
    ...resetArtifactSelectionPatch(),
    diffs: [],
    files: [],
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
  const targetProject = prev.projects.find((p) => p.id === projectId);
  const mainSessionId = findProjectMainSessionId(prev.projects, prev.sessions, projectId);
  const nextSessionId = mainSessionId || prev.activeSessionId;
  const mainSess = prev.sessions.find((s) => s.id === nextSessionId);
  const cliPatch = resolveCliSelection(
    prev.clis,
    mainSess?.cli ?? targetProject?.coordinatorCli,
    mainSess?.model,
    mainSess?.effort
  );
  ctx.store.setState({
    activeProjectId: projectId,
    activeSessionId: nextSessionId,
    isStreaming: Boolean(prev.streamingBySession[nextSessionId]),
    selectedFilePath: null,
    selectedFileContent: null,
    ...INITIAL_SELECTED_FILE_OPS_STATE,
    selectedFileLoading: false,
    selectedFileError: null,
    ...resetArtifactSelectionPatch(),
    activeTab: "chat",
    activeDestination: "home",
    mobileDrawerOpen: false,
    ...cliPatch,
  });

  await Promise.all([
    loadSessionBlocksIfNeeded(ctx, nextSessionId),
    refreshProjectWorkspace(ctx, projectId, nextSessionId),
  ]);
}

function resolveCreateProjectDirs(
  fallbackDir: string,
  extraDirs: readonly string[] | undefined
): string[] {
  if (extraDirs && extraDirs.length > 0) return [...extraDirs];
  return [fallbackDir];
}

function ensureMainSessionInList(
  sessions: readonly SessionSummary[],
  created: WorkspaceProject,
  permissionMode: StaveState["permissionMode"]
): readonly SessionSummary[] {
  const mainId = created.mainSessionId;
  if (!mainId || sessions.some((s) => s.id === mainId)) {
    return sessions;
  }
  const placeholder: SessionSummary = {
    id: mainId,
    title: created.name,
    projectId: created.id,
    worktreeMode: "direct",
    cli: created.coordinatorCli,
    permissionMode,
    epoch: 0,
    lastSeq: 0,
    eventCount: 0,
    pendingApproval: false,
    updatedAt: new Date().toISOString(),
  };
  return [placeholder, ...sessions];
}

export async function createProject(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.create">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create workspace", async () => {
    const dirs = resolveCreateProjectDirs(intent.dir, intent.dirs);
    const created = mapProject(
      await ctx.clef.call({
        op: ClefOp.PROJECT_CREATE,
        reqSchema: CreateProjectRequestSchema,
        reqInit: {
          name: intent.name,
          dir: dirs[0] ?? intent.dir,
          dirs,
          coordinatorTool: intent.coordinatorCli,
        },
        resSchema: ProjectSchema,
      })
    );
    const prev = ctx.store.getState();
    const cliPatch = resolveCliSelection(prev.clis, created.coordinatorCli);
    const nextSessions = ensureMainSessionInList(prev.sessions, created, prev.permissionMode);
    const nextActiveSessionId = created.mainSessionId ?? prev.activeSessionId;
    ctx.store.setState({
      projects: [created, ...prev.projects.filter((p) => p.id !== created.id)],
      sessions: nextSessions,
      activeProjectId: created.id,
      activeSessionId: nextActiveSessionId,
      isStreaming: Boolean(prev.streamingBySession[nextActiveSessionId]),
      activeTab: "chat",
      activeDestination: "home",
      ...cliPatch,
      newProjectDialogOpen: false,
      newProjectName: "",
      newProjectDir: "",
      newProjectDirs: [],
    });
    ctx.showToast(`Added workspace "${created.name}"`);
    if (created.mainSessionId) {
      await refreshProjectWorkspace(ctx, created.id, created.mainSessionId);
    }
  });
}
