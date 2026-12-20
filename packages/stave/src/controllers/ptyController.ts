import {
  ClefOp,
  PtyKillRequestSchema,
  PtyKillResponseSchema,
  PtyListRequestSchema,
  PtyListResponseSchema,
  PtyProfile,
  PtyResizeRequestSchema,
  PtyResizeResponseSchema,
  PtySpawnRequestSchema,
  PtySpawnResponseSchema,
  type PbPtySessionInfo,
  type PtyProfileName,
  type PtySessionSummary,
} from "@solir/protocol";
import { bindResourceTab, removeResourceTab, isBoundResource } from "../state/resourceTabs";
import type { ParsedIntentRegistry } from "../intents";
import type { PtyChunkHub } from "./ptyChunkHub";
import { runWithErrorToast, type ControllerContext } from "./types";

type PtyHandlers = Pick<
  ParsedIntentRegistry,
  "pty.list" | "pty.spawn" | "pty.resize" | "pty.kill" | "pty.select" | "pty.writeStdin"
>;

const textEncoder = new TextEncoder();

export function mapPtySession(pb: PbPtySessionInfo): PtySessionSummary {
  let profile: PtyProfileName = "sandboxed";
  if (pb.profile === PtyProfile.HOST_SHELL) {
    profile = "host_shell";
  }
  return {
    sessionId: pb.sessionId,
    projectId: pb.projectId,
    cwd: pb.cwd,
    profile,
    cols: pb.cols,
    rows: pb.rows,
    running: pb.running,
    sandboxAutoAllow: pb.sandboxAutoAllow,
    createdAtMs: Number(pb.createdAtMs),
  };
}

function removePtySession(
  map: Readonly<Record<string, PtySessionSummary>>,
  sessionId: string
): Readonly<Record<string, PtySessionSummary>> {
  const next = { ...map };
  delete next[sessionId];
  return next;
}

function terminalLocation(
  state: ReturnType<ControllerContext["store"]["getState"]>,
  intent: Parameters<PtyHandlers["pty.spawn"]>[0]
) {
  const projectId = state.activeProjectId;
  const active = state.sessions.find((s) => s.id === state.activeSessionId && !s.archived);
  if (!projectId || active?.projectId !== projectId || !active.worktreePath)
    throw new Error("Select a thread with an isolated workspace to open a terminal");
  const cwd = active.worktreePath;
  if (
    intent.profile !== "sandboxed" ||
    (intent.projectId && intent.projectId !== projectId) ||
    (intent.cwd && intent.cwd !== cwd)
  )
    throw new Error("Terminal access is limited to this thread's isolated workspace");
  return { projectId, cwd };
}

async function handlePtySpawn(
  ctx: ControllerContext,
  intent: Parameters<PtyHandlers["pty.spawn"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to start terminal session", async () => {
    const state = ctx.store.getState();
    const { projectId, cwd } = terminalLocation(state, intent);
    const res = await ctx.clef.call({
      op: ClefOp.PTY_SPAWN,
      reqSchema: PtySpawnRequestSchema,
      reqInit: {
        sessionId: "",
        projectId,
        cwd,
        profile: PtyProfile.SANDBOXED,
        cols: intent.cols,
        rows: intent.rows,
        shell: intent.shell ?? "",
        args: [],
      },
      resSchema: PtySpawnResponseSchema,
    });
    if (!res.session) return;
    const created = mapPtySession(res.session);
    ctx.store.setState((s) => ({
      ptyAvailable: true,
      ptySessionsById: { ...s.ptySessionsById, [created.sessionId]: created },
    }));
    bindResourceTab(ctx.store, state, "terminal", created.sessionId);
  });
}

function buildPtyHandlers(ctx: ControllerContext, hub: PtyChunkHub): PtyHandlers {
  return {
    "pty.list": (intent) =>
      runWithErrorToast(ctx, "Failed to list terminal sessions", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.PTY_LIST,
          reqSchema: PtyListRequestSchema,
          reqInit: { projectId: intent.projectId ?? "" },
          resSchema: PtyListResponseSchema,
        });
        const sessionsById: Record<string, PtySessionSummary> = {};
        for (const item of res.sessions) {
          const mapped = mapPtySession(item);
          sessionsById[mapped.sessionId] = mapped;
        }
        ctx.store.setState((s) => {
          if (!intent.projectId) return { ptyAvailable: true, ptySessionsById: sessionsById };
          const other = Object.entries(s.ptySessionsById).filter(
            ([, pty]) => pty.projectId !== intent.projectId
          );
          return {
            ptyAvailable: true,
            ptySessionsById: { ...Object.fromEntries(other), ...sessionsById },
          };
        });
      }),

    "pty.spawn": (intent) => handlePtySpawn(ctx, intent),

    "pty.resize": (intent) =>
      runWithErrorToast(ctx, "Failed to resize terminal", async () => {
        const res = await ctx.clef.call({
          op: ClefOp.PTY_RESIZE,
          reqSchema: PtyResizeRequestSchema,
          reqInit: { sessionId: intent.sessionId, cols: intent.cols, rows: intent.rows },
          resSchema: PtyResizeResponseSchema,
        });
        if (!res.session) return;
        const updated = mapPtySession(res.session);
        ctx.store.setState((s) => ({
          ptySessionsById: { ...s.ptySessionsById, [updated.sessionId]: updated },
        }));
      }),

    "pty.kill": (intent) =>
      runWithErrorToast(ctx, "Failed to close terminal session", async () => {
        const key = ctx.store.getState().sessionViewKey;
        await ctx.clef.call({
          op: ClefOp.PTY_KILL,
          reqSchema: PtyKillRequestSchema,
          reqInit: { sessionId: intent.sessionId },
          resSchema: PtyKillResponseSchema,
        });
        hub.clearSession(intent.sessionId);
        ctx.store.setState((s) => ({
          ptySessionsById: removePtySession(s.ptySessionsById, intent.sessionId),
        }));
        removeResourceTab(ctx.store, key, "terminal", intent.sessionId);
      }),

    "pty.select": (intent) => {
      if (!intent.sessionId) return;
      const state = ctx.store.getState();
      const pty = state.ptySessionsById[intent.sessionId];
      if (!pty?.running || pty.projectId !== (state.activeProjectId ?? "")) return;
      bindResourceTab(ctx.store, state, "terminal", intent.sessionId);
    },
    "pty.writeStdin": async (intent) => {
      const bytes = textEncoder.encode(intent.data);
      await ctx.clef.sendPtyStdin(intent.sessionId, bytes);
    },
  };
}

export function createPtyController(
  ctx: ControllerContext,
  hub: PtyChunkHub
): { readonly handlers: PtyHandlers; readonly dispose: () => void } {
  const handlers = buildPtyHandlers(ctx, hub);
  const unsubscribe = ctx.store.subscribe((state, prev) => {
    const id = state.activePtySessionId;
    if (!id || !state.workbenchOpen || !state.ptyAvailable) return;
    if (
      prev.activePtySessionId === id &&
      prev.workbenchOpen &&
      state.detachedTabIds === prev.detachedTabIds
    )
      return;
    if (!isBoundResource(state, "terminal", id)) return;
    if (!state.ptySessionsById[id] || state.detachedTabIds !== prev.detachedTabIds)
      void handlers["pty.list"]({ kind: "pty.list" });
  });
  return {
    handlers,
    dispose: () => {
      unsubscribe();
    },
  };
}
