import {
  ClefOp,
  GitHubPullRequestCreateRequestSchema,
  GitHubPullRequestStatusRequestSchema,
  GitHubPullRequestStatusResponseSchema,
  PortsKillRequestSchema,
  PortsKillResponseSchema,
  PortsListRequestSchema,
  PortsListResponseSchema,
  ProjectConfigGetRequestSchema,
  ProjectConfigResponseSchema,
  ProjectConfigRunScriptRequestSchema,
  ProjectConfigRunScriptResponseSchema,
} from "@solir/protocol";
import {
  mapGitHubPrStatusResponse,
  mapPortsListResponse,
  mapProjectConfigResponse,
  mapProjectConfigRunScriptResponse,
} from "../clef/workspaceOpsMappers";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { runWithErrorToast, type ControllerContext } from "./types";
import {
  createWorkspaceFileOpsHandlers,
  type WorkspaceFileOpsHandlers,
} from "./workspaceFileOpsHandlers";
import { createWorkspaceGitHandlers, type WorkspaceGitHandlers } from "./workspaceGitHandlers";
import {
  createStorageCleanupHandlers,
  type StorageCleanupHandlers,
} from "./storageCleanupHandlers";
import { createToolHandlers, type ToolHandlers } from "./toolController";
import { pullRequestReview } from "./pullRequest";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";

type WorkspaceConfigPortPrHandlers = Pick<
  ParsedIntentRegistry,
  | "projectConfig.get"
  | "projectConfig.runScript"
  | "ports.list"
  | "ports.kill"
  | "githubPr.review"
  | "githubPr.status"
  | "githubPr.create"
>;

type WorkspaceOpsHandlers = ToolHandlers &
  WorkspaceFileOpsHandlers &
  WorkspaceGitHandlers &
  StorageCleanupHandlers &
  WorkspaceConfigPortPrHandlers;

export async function refreshProjectConfigQuiet(
  ctx: ControllerContext,
  projectId: string
): Promise<void> {
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_CONFIG_GET,
      reqSchema: ProjectConfigGetRequestSchema,
      reqInit: { projectId },
      resSchema: ProjectConfigResponseSchema,
    });
    ctx.store.setState({ projectConfig: mapProjectConfigResponse(res) });
  } catch {
    return;
  }
}

async function refreshPortsQuiet(ctx: ControllerContext, projectId: string): Promise<void> {
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PORTS_LIST,
      reqSchema: PortsListRequestSchema,
      reqInit: { projectId },
      resSchema: PortsListResponseSchema,
    });
    ctx.store.setState({ listeningPorts: mapPortsListResponse(res) });
  } catch {
    return;
  }
}

async function handleProjectConfigGet(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"projectConfig.get">
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to load project configuration", async () => {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_CONFIG_GET,
      reqSchema: ProjectConfigGetRequestSchema,
      reqInit: { projectId: intent.projectId },
      resSchema: ProjectConfigResponseSchema,
    });
    ctx.store.setState({ projectConfig: mapProjectConfigResponse(res) });
  });
}

async function handleProjectConfigRunScript(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"projectConfig.runScript">
): Promise<void> {
  ctx.store.setState({ projectScriptBusy: true });
  try {
    await runWithErrorToast(ctx, "Failed to run project script", async () => {
      const sessionId = resolveWorkspaceSessionId(
        ctx.store.getState(),
        intent.projectId,
        intent.sessionId
      );
      const res = await ctx.clef.call({
        op: ClefOp.PROJECT_CONFIG_RUN_SCRIPT,
        reqSchema: ProjectConfigRunScriptRequestSchema,
        reqInit: {
          projectId: intent.projectId,
          sessionId,
          phase: intent.phase,
          scriptName: intent.scriptName,
          approveTrust: intent.approveTrust,
        },
        resSchema: ProjectConfigRunScriptResponseSchema,
      });
      const mapped = mapProjectConfigRunScriptResponse(res);
      ctx.store.setState({ projectScriptResult: mapped });
      if (mapped.blockedUntrusted) {
        ctx.showToast(`Script "${mapped.scriptName}" requires trust approval`);
        return;
      }
      if (intent.approveTrust) {
        await refreshProjectConfigQuiet(ctx, intent.projectId);
      }
      if (mapped.exitCode !== 0) {
        ctx.showToast(`Script "${mapped.scriptName}" exited with code ${mapped.exitCode}`);
      }
    });
  } finally {
    ctx.store.setState({ projectScriptBusy: false });
  }
}

async function handlePortsList(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ports.list">
): Promise<void> {
  ctx.store.setState({ portsLoading: true });
  try {
    await runWithErrorToast(ctx, "Failed to list listening ports", async () => {
      const res = await ctx.clef.call({
        op: ClefOp.PORTS_LIST,
        reqSchema: PortsListRequestSchema,
        reqInit: { projectId: intent.projectId ?? "" },
        resSchema: PortsListResponseSchema,
      });
      ctx.store.setState({ listeningPorts: mapPortsListResponse(res) });
    });
  } finally {
    ctx.store.setState({ portsLoading: false });
  }
}

async function handlePortsKill(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"ports.kill">
): Promise<void> {
  ctx.store.setState({ portsLoading: true });
  try {
    await runWithErrorToast(ctx, "Failed to stop listening process", async () => {
      const projectId = intent.projectId ?? "";
      const res = await ctx.clef.call({
        op: ClefOp.PORTS_KILL,
        reqSchema: PortsKillRequestSchema,
        reqInit: { pid: intent.pid, port: intent.port, projectId },
        resSchema: PortsKillResponseSchema,
      });
      if (res.killed) {
        ctx.store.setState((s) => ({
          listeningPorts: s.listeningPorts.filter((p) => p.pid !== intent.pid),
        }));
      }
      if (res.detail) {
        ctx.showToast(res.detail);
      } else if (res.killed) {
        ctx.showToast(`Stopped process ${res.pid || intent.pid}`);
      }
      await refreshPortsQuiet(ctx, projectId);
    });
  } finally {
    ctx.store.setState({ portsLoading: false });
  }
}

async function handleGithubPrStatus(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"githubPr.status">
): Promise<void> {
  const key = ctx.store.getState().sessionViewKey;
  ctx.store.setState({ githubPrLoading: true });
  try {
    await runWithErrorToast(ctx, "Failed to load GitHub pull request status", async () => {
      const sessionId = resolveWorkspaceSessionId(
        ctx.store.getState(),
        intent.projectId,
        intent.sessionId
      );
      const res = await ctx.clef.call({
        op: ClefOp.GITHUB_PR_STATUS,
        reqSchema: GitHubPullRequestStatusRequestSchema,
        reqInit: { projectId: intent.projectId, sessionId },
        resSchema: GitHubPullRequestStatusResponseSchema,
      });
      if (key === ctx.store.getState().sessionViewKey)
        ctx.store.setState({ githubPrStatus: mapGitHubPrStatusResponse(res) });
    });
  } finally {
    if (key === ctx.store.getState().sessionViewKey) ctx.store.setState({ githubPrLoading: false });
  }
}

async function handleGithubPrCreate(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"githubPr.create">
): Promise<void> {
  ctx.store.setState({ githubPrLoading: true });
  try {
    await runWithErrorToast(ctx, "Failed to create GitHub pull request", async () => {
      const sessionId = resolveWorkspaceSessionId(
        ctx.store.getState(),
        intent.projectId,
        intent.sessionId
      );
      const res = await ctx.clef.call({
        op: ClefOp.GITHUB_PR_CREATE,
        reqSchema: GitHubPullRequestCreateRequestSchema,
        reqInit: {
          projectId: intent.projectId,
          sessionId,
          title: intent.title,
          body: intent.body,
          baseBranch: intent.baseBranch ?? "",
          draft: intent.draft,
        },
        resSchema: GitHubPullRequestStatusResponseSchema,
      });
      const mapped = mapGitHubPrStatusResponse(res);
      ctx.store.setState({ githubPrStatus: mapped });
      if (mapped.hasPr && mapped.number > 0) {
        ctx.showToast(`Created PR #${mapped.number}`);
        return;
      }
      if (mapped.detail) ctx.showToast(mapped.detail);
    });
  } finally {
    ctx.store.setState({ githubPrLoading: false });
  }
}

export function createWorkspaceOpsHandlers(ctx: ControllerContext): WorkspaceOpsHandlers {
  return {
    ...createToolHandlers(ctx),
    ...createWorkspaceFileOpsHandlers(ctx),
    ...createWorkspaceGitHandlers(ctx),
    ...createStorageCleanupHandlers(ctx),
    "projectConfig.get": (intent) => handleProjectConfigGet(ctx, intent),
    "projectConfig.runScript": (intent) => handleProjectConfigRunScript(ctx, intent),
    "ports.list": (intent) => handlePortsList(ctx, intent),
    "ports.kill": (intent) => handlePortsKill(ctx, intent),
    "githubPr.review": (intent) => pullRequestReview(ctx, intent),
    "githubPr.status": (intent) => handleGithubPrStatus(ctx, intent),
    "githubPr.create": (intent) => handleGithubPrCreate(ctx, intent),
  };
}
