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
  toArrayBuffer,
  type PbPtySessionInfo,
  type PtyProfileName,
  type PtySessionSummary,
} from "@solir/protocol";
import type { ParsedIntentRegistry } from "../intents";
import {
  resolveWindowElectronPtyBridge,
  type PtyBinaryBridge,
  type PtyChunkHub,
} from "./ptyChunkHub";
import { runWithErrorToast, type ControllerContext } from "./types";

type PtyHandlers = Pick<
  ParsedIntentRegistry,
  "pty.list" | "pty.spawn" | "pty.resize" | "pty.kill" | "pty.select" | "pty.writeStdin"
>;

const textEncoder = new TextEncoder();

const PROFILE_TO_PB: Readonly<Record<PtyProfileName, PtyProfile>> = {
  sandboxed: PtyProfile.SANDBOXED,
  host_shell: PtyProfile.HOST_SHELL,
};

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

function resolveDefaultProjectCwd(ctx: ControllerContext, projectId?: string): string {
  const state = ctx.store.getState();
  const targetProjectId = projectId ?? state.activeProjectId ?? "";
  if (!targetProjectId) return "";
  const project = state.projects.find((p) => p.id === targetProjectId);
  return project?.dir ?? "";
}

function attachPtyBridgeSubscription(bridge: PtyBinaryBridge | null, hub: PtyChunkHub): () => void {
  if (!bridge) return () => {};
  if (typeof bridge.onChunkBatch === "function") {
    return bridge.onChunkBatch((chunks) => {
      for (const chunk of chunks) {
        hub.push(chunk.sessionId, new Uint8Array(chunk.bytes));
      }
    });
  }
  if (typeof bridge.onChunk === "function") {
    return bridge.onChunk((chunk) => {
      hub.push(chunk.sessionId, new Uint8Array(chunk.bytes));
    });
  }
  return () => {};
}

function removePtySession(
  map: Readonly<Record<string, PtySessionSummary>>,
  sessionId: string
): Readonly<Record<string, PtySessionSummary>> {
  const next = { ...map };
  delete next[sessionId];
  return next;
}

function resolveNextActivePtyId(
  sessions: Readonly<Record<string, PtySessionSummary>>,
  currentId: string | null
): string | null {
  if (currentId && sessions[currentId]) return currentId;
  const first = Object.keys(sessions)[0];
  return first ?? null;
}

async function handlePtySpawn(
  ctx: ControllerContext,
  intent: Parameters<PtyHandlers["pty.spawn"]>[0]
): Promise<void> {
  await runWithErrorToast(ctx, "Failed to start terminal session", async () => {
    const state = ctx.store.getState();
    const projectId = intent.projectId ?? state.activeProjectId ?? "";
    const cwd = intent.cwd ?? resolveDefaultProjectCwd(ctx, projectId);
    const res = await ctx.clef.call({
      op: ClefOp.PTY_SPAWN,
      reqSchema: PtySpawnRequestSchema,
      reqInit: {
        sessionId: "",
        projectId,
        cwd,
        profile: PROFILE_TO_PB[intent.profile],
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
      activePtySessionId: created.sessionId,
    }));
  });
}

function buildPtyHandlers(
  ctx: ControllerContext,
  hub: PtyChunkHub,
  getBridge: () => PtyBinaryBridge | null
): PtyHandlers {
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
        ctx.store.setState((s) => ({
          ptyAvailable: true,
          ptySessionsById: sessionsById,
          activePtySessionId: resolveNextActivePtyId(sessionsById, s.activePtySessionId),
        }));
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
        await ctx.clef.call({
          op: ClefOp.PTY_KILL,
          reqSchema: PtyKillRequestSchema,
          reqInit: { sessionId: intent.sessionId },
          resSchema: PtyKillResponseSchema,
        });
        hub.clearSession(intent.sessionId);
        ctx.store.setState((s) => {
          const remaining = removePtySession(s.ptySessionsById, intent.sessionId);
          return {
            ptySessionsById: remaining,
            activePtySessionId: resolveNextActivePtyId(remaining, s.activePtySessionId),
          };
        });
      }),

    "pty.select": (intent) => {
      ctx.store.setState({ activePtySessionId: intent.sessionId });
    },

    "pty.writeStdin": async (intent) => {
      const bytes = textEncoder.encode(intent.data);
      const bridge = getBridge();
      if (bridge) {
        await bridge.send(intent.sessionId, toArrayBuffer(bytes));
        return;
      }
      await ctx.clef.sendPtyStdin(intent.sessionId, bytes);
    },
  };
}

export function createPtyController(
  ctx: ControllerContext,
  hub: PtyChunkHub,
  explicitBridge?: PtyBinaryBridge | null
): { readonly handlers: PtyHandlers; readonly dispose: () => void } {
  const getBridge = (): PtyBinaryBridge | null => {
    if (explicitBridge !== undefined) return explicitBridge;
    return resolveWindowElectronPtyBridge();
  };

  const unsubBridge = attachPtyBridgeSubscription(getBridge(), hub);
  return {
    handlers: buildPtyHandlers(ctx, hub, getBridge),
    dispose: () => {
      unsubBridge();
    },
  };
}
