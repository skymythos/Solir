import {
  BootstrapRequestSchema,
  BootstrapResponseSchema,
  ClefOp,
  CreateSessionRequestSchema,
  DeleteSessionRequestSchema,
  ForkSessionRequestSchema,
  SessionSchema,
  StopSessionRequestSchema,
  TurnEventSchema,
} from "@solir/protocol";
import {
  parseBootstrapState,
  resolveActiveSessionId,
  type ParsedBootstrapState,
} from "../clef/bootstrapMapper";
import { mapSession } from "../clef/mappers";
import type { ParsedIntentRegistry } from "../intents";
import { evictPassiveSessionBlocks, touchLruOrder, type StaveState } from "../state/store";
import { deleteProject, setProjectArchived, setSessionArchived } from "./archiveHelpers";
import { resolveCliSelection, type CliSelectionPatch } from "./cliSelection";
import {
  addProjectDraftDir,
  createProject,
  pickProjectDirectory,
  readProjectFile,
  removeProjectDraftDir,
  selectProject,
  setProjectDraft,
} from "./projectHelpers";
import { loadSessionBlocksIfNeeded } from "./sessionBlockLoader";
import { ALL_SYNC_TOPICS } from "./syncController";
import { runWithErrorToast, type ControllerContext } from "./types";

type SessionHandlers = Pick<
  ParsedIntentRegistry,
  | "session.bootstrap"
  | "session.select"
  | "session.create"
  | "session.delete"
  | "session.setArchived"
  | "session.stop"
  | "session.fork"
  | "project.setDraft"
  | "project.addDraftDir"
  | "project.removeDraftDir"
  | "project.pickDirectory"
  | "project.select"
  | "project.readFile"
  | "project.create"
  | "project.setArchived"
  | "project.delete"
>;

function resolveBootstrapCliPatch(
  parsed: ParsedBootstrapState,
  current: StaveState
): Partial<CliSelectionPatch> {
  const activeProject = parsed.projects.find((p) => p.id === current.activeProjectId);
  if (activeProject?.coordinatorCli) {
    return resolveCliSelection(parsed.clis, activeProject.coordinatorCli) ?? {};
  }
  if (parsed.clis.length === 0) return {};
  const hasCurrent = parsed.clis.some((c) => c.id === current.selectedCli);
  let targetCli = parsed.clis[0]?.id;
  if (hasCurrent) {
    targetCli = current.selectedCli;
  }
  return resolveCliSelection(parsed.clis, targetCli) ?? {};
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
    const cliPatch = resolveBootstrapCliPatch(parsed, current);
    ctx.store.setState({
      connected: true,
      runtimeMode: "live",
      ...parsed,
      ...cliPatch,
      activeSessionId: resolveActiveSessionId(parsed.sessions, current.activeSessionId),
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

async function runCreateSession(
  ctx: ControllerContext,
  intent: Parameters<SessionHandlers["session.create"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to create session", async () => {
    const prev = ctx.store.getState();
    const projectId = intent.projectId ?? prev.activeProjectId ?? "";
    const targetProject = prev.projects.find((p) => p.id === projectId);
    const projectPatch = resolveCliSelection(prev.clis, targetProject?.coordinatorCli);
    const toolId = intent.cli ?? projectPatch?.selectedCli ?? prev.selectedCli;
    const created = mapSession(
      await ctx.clef.call({
        op: ClefOp.SESSION_CREATE,
        reqSchema: CreateSessionRequestSchema,
        reqInit: {
          title: intent.title,
          projectId,
          toolId,
        },
        resSchema: SessionSchema,
      })
    );
    const createdPatch = resolveCliSelection(prev.clis, created.cli);
    const nextLocks = nextSessionLocks(prev.cliLockedBySession, created.id, Boolean(intent.cli));
    ctx.store.setState((s) => {
      const intermediate: StaveState = {
        ...s,
        sessions: [created, ...s.sessions.filter((it) => it.id !== created.id)],
        activeSessionId: created.id,
        ...createdPatch,
        cliLockedBySession: nextLocks,
        activeTab: "chat",
        mobileDrawerOpen: false,
        blockIdsBySession: { ...s.blockIdsBySession, [created.id]: [] },
        loadedSessionIds: { ...s.loadedSessionIds, [created.id]: true },
        sessionBlockLruOrder: touchLruOrder(s.sessionBlockLruOrder, created.id),
      };
      return { ...intermediate, ...evictPassiveSessionBlocks(intermediate, created.id) };
    });
    ctx.showToast(`Created session "${created.title}"`);
  });
}

function clearUnreadForSession(
  unread: Readonly<Record<string, number>>,
  sessionId: string
): Readonly<Record<string, number>> {
  if (!unread[sessionId]) return unread;
  const next = { ...unread };
  delete next[sessionId];
  return next;
}

async function runSelectSession(ctx: ControllerContext, sessionId: string): Promise<void> {
  ctx.store.setState((prev) => {
    const targetSession = prev.sessions.find((s) => s.id === sessionId);
    const cliPatch = resolveCliSelection(prev.clis, targetSession?.cli);
    const nextProjectId = targetSession?.projectId ?? prev.activeProjectId;
    const intermediate: StaveState = {
      ...prev,
      activeSessionId: sessionId,
      activeProjectId: nextProjectId,
      ...cliPatch,
      activeTab: "chat",
      mobileDrawerOpen: false,
      unreadBySession: clearUnreadForSession(prev.unreadBySession, sessionId),
    };
    return { ...intermediate, ...evictPassiveSessionBlocks(intermediate, sessionId) };
  });
  await loadSessionBlocksIfNeeded(ctx, sessionId);
}

export function createSessionHandlers(ctx: ControllerContext): SessionHandlers {
  return {
    "session.bootstrap": () => runBootstrap(ctx),
    "session.select": (intent) => runSelectSession(ctx, intent.sessionId),
    "session.create": (intent) => runCreateSession(ctx, intent),
    "session.delete": (intent) =>
      runWithErrorToast(ctx, "Failed to remove session", async () => {
        await ctx.clef.call({
          op: ClefOp.SESSION_DELETE,
          reqSchema: DeleteSessionRequestSchema,
          reqInit: { sessionId: intent.sessionId },
          resSchema: SessionSchema,
        });
        const prev = ctx.store.getState();
        const remaining = prev.sessions.filter((s) => s.id !== intent.sessionId);
        let nextActive = prev.activeSessionId;
        if (prev.activeSessionId === intent.sessionId) {
          nextActive = remaining.find((s) => !s.archived)?.id ?? "";
        }
        ctx.store.setState({ sessions: remaining, activeSessionId: nextActive });
        ctx.showToast("Session removed");
      }),
    "session.setArchived": (intent) => setSessionArchived(ctx, intent),
    "session.stop": (intent) =>
      runWithErrorToast(ctx, "Failed to stop session", async () => {
        await ctx.clef.call({
          op: ClefOp.SESSION_STOP,
          reqSchema: StopSessionRequestSchema,
          reqInit: { sessionId: intent.sessionId },
          resSchema: TurnEventSchema,
        });
        ctx.store.setState({ isStreaming: false });
      }),
    "session.fork": (intent) =>
      runWithErrorToast(ctx, "Failed to fork session", async () => {
        const forked = mapSession(
          await ctx.clef.call({
            op: ClefOp.SESSION_FORK,
            reqSchema: ForkSessionRequestSchema,
            reqInit: { sessionId: intent.sessionId, newWorktree: intent.newWorktree },
            resSchema: SessionSchema,
          })
        );
        const prev = ctx.store.getState();
        ctx.store.setState({ sessions: [forked, ...prev.sessions], activeSessionId: forked.id });
      }),
    "project.setDraft": (intent) => setProjectDraft(ctx, intent),
    "project.addDraftDir": (intent) => addProjectDraftDir(ctx, intent),
    "project.removeDraftDir": (intent) => removeProjectDraftDir(ctx, intent),
    "project.pickDirectory": () => pickProjectDirectory(ctx),
    "project.select": (intent) => selectProject(ctx, intent),
    "project.readFile": (intent) => readProjectFile(ctx, intent),
    "project.create": (intent) => createProject(ctx, intent),
    "project.setArchived": (intent) => setProjectArchived(ctx, intent),
    "project.delete": (intent) => deleteProject(ctx, intent),
  };
}
