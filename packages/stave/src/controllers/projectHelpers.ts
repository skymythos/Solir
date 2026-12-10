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
  ReadFileRequestSchema,
  ReadFileResponseSchema,
} from "@solir/protocol";
import { mapSessionThread } from "../clef/catalogMappers";
import { mapProject } from "../clef/mappers";
import type { ParsedIntentByKind } from "../intents";
import { resolveCliSelection } from "./cliSelection";
import { runWithErrorToast, type ControllerContext } from "./types";

function appendDraftDirList(existing: readonly string[], dir: string): readonly string[] {
  const clean = dir.trim();
  if (!clean || existing.includes(clean)) return existing;
  return [...existing, clean];
}

export function setProjectDraft(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.setDraft">
): void {
  ctx.store.setState((s) => ({
    newProjectName: intent.name ?? s.newProjectName,
    newProjectDir: intent.dir ?? s.newProjectDir,
  }));
}

export function addProjectDraftDir(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.addDraftDir">
): void {
  ctx.store.setState((s) => {
    const nextDirs = appendDraftDirList(s.newProjectDirs, intent.dir);
    return {
      newProjectDirs: nextDirs,
      newProjectDir: nextDirs[0] ?? s.newProjectDir,
    };
  });
}

export function removeProjectDraftDir(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.removeDraftDir">
): void {
  ctx.store.setState((s) => {
    const nextDirs = s.newProjectDirs.filter((d) => d !== intent.dir);
    return {
      newProjectDirs: nextDirs,
      newProjectDir: nextDirs[0] ?? "",
    };
  });
}

export async function pickProjectDirectory(ctx: ControllerContext): Promise<void> {
  if (!ctx.store.getState().capabilities.supportsFilePicker || !ctx.native.desktop.file) {
    ctx.showToast("Directory picker is only available in the Desktop app");
    return;
  }
  const picked = await ctx.native.desktop.file.pickDirectory();
  if (!picked) return;
  addProjectDraftDir(ctx, { kind: "project.addDraftDir", dir: picked });
}

function mapFileKind(isDir: boolean): "directory" | "file" {
  if (isDir) return "directory";
  return "file";
}

function resolveCreateProjectDirs(
  fallbackDir: string,
  extraDirs: readonly string[] | undefined
): string[] {
  if (extraDirs && extraDirs.length > 0) return [...extraDirs];
  return [fallbackDir];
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
    ctx.store.setState({
      projects: [created, ...prev.projects.filter((p) => p.id !== created.id)],
      activeProjectId: created.id,
      ...cliPatch,
      newProjectDialogOpen: false,
      newProjectName: "",
      newProjectDir: "",
      newProjectDirs: [],
    });
    ctx.showToast(`Added workspace "${created.name}"`);
  });
}

export async function selectProject(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.select">
): Promise<void> {
  const prev = ctx.store.getState();
  const targetProject = prev.projects.find((p) => p.id === intent.projectId);
  const cliPatch = resolveCliSelection(prev.clis, targetProject?.coordinatorCli);
  ctx.store.setState({
    activeProjectId: intent.projectId,
    selectedFilePath: null,
    selectedFileContent: null,
    selectedFileLoading: false,
    selectedFileError: null,
    ...cliPatch,
  });
  if (!intent.projectId) return;
  const projectId = intent.projectId;
  const sessionId = prev.activeSessionId;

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

    ctx.store.setState((s) => ({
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
      threadsBySession: {
        ...s.threadsBySession,
        [sessionId]: threadsRes.threads.map(mapSessionThread),
      },
    }));
  });
}

function formatReadFileError(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return "Failed to read file";
}

export async function readProjectFile(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.readFile">
): Promise<void> {
  const state = ctx.store.getState();
  const projectId = intent.projectId ?? state.activeProjectId ?? state.projects[0]?.id ?? "";
  if (!projectId) {
    ctx.store.setState({
      selectedFilePath: intent.path,
      selectedFileContent: null,
      selectedFileLoading: false,
      selectedFileError: "No active project selected",
    });
    return;
  }

  ctx.store.setState({
    selectedFilePath: intent.path,
    selectedFileContent: null,
    selectedFileLoading: true,
    selectedFileError: null,
  });

  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_READ_FILE,
      reqSchema: ReadFileRequestSchema,
      reqInit: { projectId, relPath: intent.path },
      resSchema: ReadFileResponseSchema,
    });
    if (ctx.store.getState().selectedFilePath !== intent.path) return;
    ctx.store.setState({
      selectedFilePath: res.relPath || intent.path,
      selectedFileContent: res.content,
      selectedFileLoading: false,
      selectedFileError: null,
    });
  } catch (err) {
    if (ctx.store.getState().selectedFilePath !== intent.path) return;
    ctx.store.setState({
      selectedFileContent: null,
      selectedFileLoading: false,
      selectedFileError: formatReadFileError(err),
    });
  }
}
