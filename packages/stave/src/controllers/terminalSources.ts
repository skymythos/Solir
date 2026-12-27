import type { SourceList } from "../state/navigationTypes";
import {
  ClefOp,
  PtyKillRequestSchema,
  PtyKillResponseSchema,
  TerminalSourcesRequestSchema,
  TerminalSourcesResponseSchema,
  type PtySessionSummary,
  type TerminalSourcesResponse,
} from "@solir/protocol";
import { updateSessionView } from "../state/sessionView";
import {
  currentSources,
  liveTerminal,
  terminalOwner,
  terminalWorkspace,
  removePtySession,
} from "../state/terminal";
import type { StaveState } from "../state/types";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { ControllerContext } from "./types";
import type { PtyChunkHub } from "./ptyChunkHub";

type SourcesIntent = Parameters<ParsedIntentRegistry["pty.sources"]>[0];
type SpawnIntent = Parameters<ParsedIntentRegistry["pty.spawn"]>[0];
const emptyList: SourceList = { roots: [], available: [], generation: 0n, status: "loading" };

function publishSources(ctx: ControllerContext, key: string, value: SourceList) {
  ctx.store.setState((s) => ({ terminalSources: new Map(s.terminalSources).set(key, value) }));
}

function nextSources(
  previous: SourceList,
  response: TerminalSourcesResponse,
  refresh: boolean
): SourceList {
  if (response.generation < previous.generation) return { ...previous, status: "ready" };
  const { available } = response;
  if (refresh && response.generation === previous.generation)
    return {
      roots: response.roots,
      available: previous.available,
      generation: response.generation,
      status: "ready",
    };
  return { roots: response.roots, available, generation: response.generation, status: "ready" };
}

function checkRoots(response: TerminalSourcesResponse, state: StaveState) {
  if (response.roots[0]?.cwd !== terminalWorkspace(state))
    throw new Error("Terminal source changed");
}
function prepareSourceRequest(
  state: StaveState,
  refresh: boolean,
  pending: ReadonlyMap<string, symbol>
) {
  if (refresh && pending.has(state.sessionViewKey)) return;
  if (!state.connected || !state.ptyAvailable || !state.activeProjectId) return;
  const sessionId = terminalOwner(state);
  if (!sessionId) return;
  return { projectId: state.activeProjectId, sessionId };
}

export function sourceController(ctx: ControllerContext) {
  const pending = new Map<string, symbol>();
  return async function sources(intent: SourcesIntent) {
    const state = ctx.store.getState();
    const refresh = intent.action === "refresh";
    const request = prepareSourceRequest(state, refresh, pending);
    if (!request) return;
    const key = state.sessionViewKey;

    const token = Symbol();
    pending.set(key, token);
    const previous = currentSources(state) ?? emptyList;
    if (!refresh) publishSources(ctx, key, { ...previous, status: "loading" });
    try {
      const response = await ctx.clef.call({
        op: ClefOp.TERMINAL_SOURCES,
        reqSchema: TerminalSourcesRequestSchema,
        reqInit: {
          ...request,
          action: intent.action,
          sourceId: intent.sourceId,
          folder: intent.folder,
        },
        resSchema: TerminalSourcesResponseSchema,
      });
      if (pending.get(key) !== token) return;
      checkRoots(response, state);
      publishSources(ctx, key, nextSources(previous, response, refresh));
    } catch {
      if (pending.get(key) === token) publishSources(ctx, key, { ...previous, status: "failed" });
    } finally {
      if (pending.get(key) === token) pending.delete(key);
    }
  };
}

function currentRoot(state: StaveState, intent: SpawnIntent) {
  const projectId = state.activeProjectId;
  const cwd = terminalWorkspace(state);
  if (!projectId || !cwd || !state.ptyAvailable || !state.connected)
    throw new Error("Select a thread with an isolated workspace to open a terminal");
  if (
    intent.profile !== "sandboxed" ||
    (intent.projectId && intent.projectId !== projectId) ||
    (intent.cwd && intent.cwd !== cwd)
  )
    throw new Error("Terminal access is limited to this thread's isolated workspace");
  return { projectId, cwd, ownerSessionId: terminalOwner(state) };
}

export function terminalLocation(state: StaveState, intent: SpawnIntent) {
  const { projectId, cwd, ownerSessionId } = currentRoot(state, intent);
  if (intent.sourceKey === undefined && !intent.replaceSessionId)
    return { projectId, cwd, ownerSessionId, sourceKey: "" };
  const root = currentSources(state)?.roots.find((r) => r.key === intent.sourceKey);
  if (!root || !ownerSessionId) throw new Error("This terminal source is unavailable");
  if (intent.replaceSessionId) checkPrompt(state, intent.replaceSessionId, ownerSessionId);
  return {
    projectId,
    cwd: root.cwd,
    ownerSessionId,
    sourceKey: root.key,
    replaceSessionId: intent.replaceSessionId,
  };
}

function checkPrompt(state: StaveState, id: string, owner: string) {
  const session = liveTerminal(state, id);
  if (
    !session ||
    session.hasInput ||
    session.ownerSessionId !== owner ||
    state.activePtySessionId !== id
  )
    throw new Error("Choose a source before typing in the terminal");
}

export function checkTerminal(
  session: PtySessionSummary,
  source: ReturnType<typeof terminalLocation>
) {
  if (
    session.profile !== "sandboxed" ||
    session.cwd !== source.cwd ||
    session.projectId !== source.projectId ||
    (session.ownerSessionId ?? "") !== source.ownerSessionId ||
    (session.sourceKey ?? "") !== source.sourceKey
  )
    throw new Error("Terminal does not belong to this workspace");
}

export async function replaceTerminal(
  ctx: ControllerContext,
  hub: PtyChunkHub,
  origin: StaveState,
  { id, next }: { id: string; next: string }
) {
  if (id === next) return;
  let committed = false;
  updateSessionView(ctx.store, origin.sessionViewKey, (view) => {
    const tab = view.workspaceTabs.find(
      (t) => t.id === origin.activeWorkspaceTabId && t.kind === "terminal" && t.targetId === id
    );
    if (!tab) {
      committed = view.workspaceTabs.some((t) => t.kind === "terminal" && t.targetId === next);
      return;
    }
    committed = true;
    return {
      workspaceTabs: view.workspaceTabs.map((t) => {
        if (t !== tab) return t;
        return { ...tab, targetId: next };
      }),
    };
  });
  hub.clearSession(id);
  ctx.store.setState((s) => ({ ptySessionsById: removePtySession(s.ptySessionsById, id) }));
  if (committed) return;
  await ctx.clef.call({
    op: ClefOp.PTY_KILL,
    reqSchema: PtyKillRequestSchema,
    reqInit: { sessionId: next },
    resSchema: PtyKillResponseSchema,
  });
  hub.clearSession(next);
  ctx.store.setState((s) => ({ ptySessionsById: removePtySession(s.ptySessionsById, next) }));
}
