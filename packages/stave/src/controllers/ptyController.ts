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
import {
  sourceController,
  terminalLocation,
  checkTerminal,
  replaceTerminal,
} from "./terminalSources";
import { bindResourceTab, removeResourceTab, isBoundResource } from "../state/resourceTabs";
import type { StaveState } from "../state/types";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { PtyChunkHub } from "./ptyChunkHub";
import {
  activeTerminal,
  liveTerminal,
  removePtySession,
  terminalListPatch,
  terminalSlotKey,
  workspaceTerminal,
} from "../state/terminal";
import { runWithErrorToast, showErrorToast, type ControllerContext } from "./types";

type PtyHandlers = Pick<
  ParsedIntentRegistry,
  | "pty.sources"
  | "pty.list"
  | "pty.spawn"
  | "pty.resize"
  | "pty.kill"
  | "pty.select"
  | "pty.writeStdin"
>;

const textEncoder = new TextEncoder();

function validPtySession(pb: PbPtySessionInfo) {
  return Boolean(
    pb.sessionId && (pb.profile === PtyProfile.SANDBOXED || pb.profile === PtyProfile.HOST_SHELL)
  );
}

function mapPtySession(pb: PbPtySessionInfo, hub: PtyChunkHub): PtySessionSummary {
  let profile: PtyProfileName = "sandboxed";
  if (pb.profile === PtyProfile.HOST_SHELL) {
    profile = "host_shell";
  }
  return {
    sessionId: pb.sessionId,
    sourceKey: pb.sourceKey,
    replacesSessionId: pb.replacesSessionId,
    ownerSessionId: pb.ownerSessionId,
    hasInput: pb.hasInput,
    projectId: pb.projectId,
    cwd: pb.cwd,
    profile,
    cols: pb.cols,
    rows: pb.rows,
    running: pb.running && !hub.hasExited(pb.sessionId),
    sandboxAutoAllow: pb.sandboxAutoAllow,
    createdAtMs: Number(pb.createdAtMs),
  };
}

function starting(ctx: ControllerContext, key: string, status?: "opening" | "failed") {
  ctx.store.setState((state) => {
    const ptyStarting = new Map(state.ptyStarting);
    if (!status) ptyStarting.delete(key);
    if (status) ptyStarting.set(key, status);
    return { ptyStarting };
  });
}

async function handlePtySpawn(
  hub: PtyChunkHub,
  ctx: ControllerContext,
  intent: Parameters<PtyHandlers["pty.spawn"]>[0]
): Promise<void> {
  const state = ctx.store.getState();
  const key = terminalSlotKey(state);
  if (state.ptyStarting.get(key) === "opening") return;
  starting(ctx, key, "opening");
  try {
    const source = terminalLocation(state, intent);
    const res = await ctx.clef.call({
      op: ClefOp.PTY_SPAWN,
      reqSchema: PtySpawnRequestSchema,
      reqInit: {
        sessionId: "",
        ...source,
        profile: PtyProfile.SANDBOXED,
        cols: intent.cols,
        rows: intent.rows,
        shell: intent.shell ?? "",
        args: [],
      },
      resSchema: PtySpawnResponseSchema,
    });
    if (!res.session || !validPtySession(res.session)) throw new Error("No terminal returned");
    const created = mapPtySession(res.session, hub);
    checkTerminal(created, source);
    ctx.store.setState((s) => ({
      ptyAvailable: true,
      ptySessionsById: { ...s.ptySessionsById, [created.sessionId]: created },
    }));
    if (intent.replaceSessionId)
      await replaceTerminal(ctx, hub, state, {
        id: intent.replaceSessionId,
        next: created.sessionId,
      });
    else bindResourceTab(ctx.store, state, "terminal", created.sessionId);
    starting(ctx, key);
  } catch (error) {
    starting(ctx, key, "failed");
    showErrorToast(ctx, error, "Failed to start terminal session");
  }
}

function listTerminals(ctx: ControllerContext, hub: PtyChunkHub) {
  let request = 0;
  return async ({ projectId }: Parameters<PtyHandlers["pty.list"]>[0]) => {
    const before = ctx.store.getState();
    const current = ++request;
    ctx.store.setState({ ptyConnection: "checking" });
    try {
      const res = await ctx.clef.call({
        op: ClefOp.PTY_LIST,
        reqSchema: PtyListRequestSchema,
        reqInit: { projectId: projectId ?? "" },
        resSchema: PtyListResponseSchema,
      });
      if (request !== current) return;
      const received = res.sessions.filter(validPtySession).map((item) => mapPtySession(item, hub));
      ctx.store.setState((state) => ({
        ptyConnection: "ready",
        ptyAvailable: true,
        ...terminalListPatch(before, state, received, projectId),
      }));
    } catch (error) {
      if (request !== current) return;
      ctx.store.setState({ ptyConnection: "failed" });
      showErrorToast(ctx, error, "Failed to list terminal sessions");
    }
  };
}

function buildPtyHandlers(ctx: ControllerContext, hub: PtyChunkHub): PtyHandlers {
  return {
    "pty.sources": sourceController(ctx),
    "pty.list": listTerminals(ctx, hub),
    "pty.spawn": (intent) => handlePtySpawn(hub, ctx, intent),

    "pty.resize": (intent) =>
      runWithErrorToast(ctx, "Failed to resize terminal", async () => {
        const state = ctx.store.getState();
        if (state.ptyStarting.get(terminalSlotKey(state)) === "opening") return;
        const before = liveTerminal(state, intent.sessionId);
        if (!before) return;
        const res = await ctx.clef.call({
          op: ClefOp.PTY_RESIZE,
          reqSchema: PtyResizeRequestSchema,
          reqInit: { sessionId: intent.sessionId, cols: intent.cols, rows: intent.rows },
          resSchema: PtyResizeResponseSchema,
        });
        if (res.session?.sessionId !== intent.sessionId) return;
        const { cols, rows } = res.session;
        ctx.store.setState((s) => {
          const current = s.ptySessionsById[intent.sessionId];
          if (!current?.running || current.createdAtMs !== before.createdAtMs) return s;
          return {
            ptySessionsById: {
              ...s.ptySessionsById,
              [intent.sessionId]: { ...current, cols, rows },
            },
          };
        });
      }),

    "pty.kill": (intent) =>
      runWithErrorToast(ctx, "Failed to close terminal session", async () => {
        const state = ctx.store.getState();
        const key = state.sessionViewKey;
        const current = workspaceTerminal(state, intent.sessionId);
        if (!current || !isBoundResource(state, "terminal", intent.sessionId)) return;
        if (current.running)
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
      if (!workspaceTerminal(state, intent.sessionId)?.running) return;
      bindResourceTab(ctx.store, state, "terminal", intent.sessionId);
    },
    "pty.writeStdin": async (intent) => {
      const current = liveTerminal(ctx.store.getState(), intent.sessionId);
      if (!current || !intent.data) return;
      if (current.ownerSessionId && !current.hasInput)
        ctx.store.setState((s) => ({
          ptySessionsById: {
            ...s.ptySessionsById,
            [current.sessionId]: { ...current, hasInput: true },
          },
        }));
      const bytes = textEncoder.encode(intent.data);
      await ctx.clef.sendPtyStdin(intent.sessionId, bytes);
    },
  };
}

function sourceSyncRequired(state: StaveState, prev: StaveState, id: string) {
  return (
    id !== prev.activePtySessionId ||
    !prev.connected ||
    !prev.workbenchOpen ||
    state.detachedTabIds !== prev.detachedTabIds
  );
}

function syncRequired(state: StaveState, prev: StaveState, id: string) {
  if (!prev.connected || state.detachedTabIds !== prev.detachedTabIds) return true;
  if (prev.activePtySessionId === id && prev.workbenchOpen) return false;
  return !activeTerminal(state);
}

export function createPtyController(
  ctx: ControllerContext,
  hub: PtyChunkHub
): { readonly handlers: PtyHandlers; readonly dispose: () => void } {
  const handlers = buildPtyHandlers(ctx, hub);
  const unsubscribe = ctx.store.subscribe((state, prev) => {
    const id = state.activePtySessionId;
    if (!id || !state.workbenchOpen || !state.ptyAvailable || !state.connected) return;
    if (!isBoundResource(state, "terminal", id)) return;
    if (sourceSyncRequired(state, prev, id))
      void handlers["pty.sources"]({ kind: "pty.sources", action: "refresh" });
    if (!syncRequired(state, prev, id)) return;
    void handlers["pty.list"]({ kind: "pty.list" });
  });
  return {
    handlers,
    dispose: () => {
      unsubscribe();
    },
  };
}
