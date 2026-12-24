import {
  ClefOp,
  SessionProcessesRequestSchema,
  SessionProcessesResponseSchema,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents";
import type { ControllerContext } from "./types";
import { stopSession } from "./sessionThreadHelpers";

import type { SessionProcessList } from "../state/sessionProcesses";
type Action = ParsedIntentByKind<"session.processes">;

function stopChild(ctx: ControllerContext, incoming: Action) {
  const s = ctx.store.getState();
  const child = s.sessions.find((x) => x.id === incoming.processId);
  if (!child || !incoming.revision || child.sshHostId || child.executionEnv === "remote") return;
  if (child.latestRun?.runId !== incoming.revision || child.parentSessionId !== incoming.sessionId)
    return;
  const agents = s.subagentsBySession[incoming.sessionId];
  if (
    !agents?.some(
      (x) =>
        x.childSessionId === child.id &&
        x.runId === incoming.revision &&
        ["running", "waiting_approval"].includes(x.status)
    )
  )
    return;
  return stopSession(ctx, child.id);
}

function save(ctx: ControllerContext, sid: string, next: SessionProcessList) {
  ctx.store.setState((s) => ({ processesBySession: { ...s.processesBySession, [sid]: next } }));
}

function connected(ctx: ControllerContext, sid: string) {
  const state = ctx.store.getState();
  return sid && state.activeSessionId === sid && state.connected;
}
function currentSnapshot(intent: Action, prev?: SessionProcessList) {
  if (prev?.busy) return false;
  if (intent.action === "list") return true;
  return Boolean(intent.revision && intent.revision === prev?.snapshot?.revision);
}

export async function sessionProcesses(ctx: ControllerContext, intent: Action) {
  const s = ctx.store.getState();
  const { sessionId, action, revision, processId } = intent;
  if (!connected(ctx, sessionId)) return;
  if (action === "stop-agent") return stopChild(ctx, intent);
  const prev = s.processesBySession[sessionId];
  if (!currentSnapshot(intent, prev)) return;
  const pending: SessionProcessList = { snapshot: prev?.snapshot, busy: action };
  save(ctx, sessionId, pending);
  try {
    const snapshot = await ctx.clef.call({
      op: ClefOp.SESSION_PROCESSES,
      reqSchema: SessionProcessesRequestSchema,
      resSchema: SessionProcessesResponseSchema,
      reqInit: { sessionId, action, processId, revision },
      timeoutMs: 10000,
    });
    if (snapshot.sessionId !== sessionId) throw new Error("Wrong process owner");
    if (ctx.store.getState().processesBySession[sessionId] === pending)
      save(ctx, sessionId, { snapshot });
  } catch {
    if (ctx.store.getState().processesBySession[sessionId] !== pending) return;
    save(ctx, sessionId, { failed: true, snapshot: pending.snapshot });
  }
}
