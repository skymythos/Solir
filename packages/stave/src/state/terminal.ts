import type { PtySessionSummary } from "@solir/protocol";
import type { SessionView } from "./viewTypes";
import type { StaveState, StaveStoreApi } from "./types";
import { isBoundResource } from "./resourceTabs";

import { toolSession as terminalOwner, toolWorkspace as terminalWorkspace } from "./toolWorkspace";
export { terminalOwner, terminalWorkspace };

export function currentSources(state: StaveState) {
  return state.terminalSources.get(state.sessionViewKey);
}
export function terminalSlotKey(state: StaveState) {
  return JSON.stringify([state.sessionViewKey, state.activeWorkspaceTabId]);
}

export function workspaceTerminal(state: StaveState, id: string) {
  const session = state.ptySessionsById[id];
  if (session?.profile !== "sandboxed" || session.projectId !== state.activeProjectId) return;
  if (session.ownerSessionId && session.ownerSessionId !== state.activeSessionId) return;
  if (!session.cwd) return;
  if (session.sourceKey) {
    if (session.ownerSessionId !== terminalOwner(state)) return;
    return session;
  }
  if (session.cwd !== terminalWorkspace(state)) return;
  return session;
}

export function activeTerminal(state: StaveState) {
  const id = state.activePtySessionId;
  if (!id || !isBoundResource(state, "terminal", id)) return;
  return workspaceTerminal(state, id);
}

export function liveTerminal(state: StaveState, id: string) {
  const session = workspaceTerminal(state, id);
  if (!state.connected || !session?.running || !isBoundResource(state, "terminal", id)) return;
  return session;
}

export function setTerminalExit(store: StaveStoreApi, id: string) {
  store.setState((state) => {
    const session = state.ptySessionsById[id];
    if (!session?.running) return state;
    return { ptySessionsById: { ...state.ptySessionsById, [id]: { ...session, running: false } } };
  });
}

export function mergeTerminalList(
  before: StaveState,
  current: StaveState,
  received: readonly PtySessionSummary[],
  project?: string
) {
  const next = new Map(received.map((item) => [item.sessionId, item]));
  for (const [id, session] of Object.entries(current.ptySessionsById)) {
    if (
      session !== before.ptySessionsById[id] ||
      !session.running ||
      (project && session.projectId !== project)
    ) {
      next.set(id, session);
      continue;
    }
    if (!next.has(id) && isBoundResource(current, "terminal", id))
      next.set(id, { ...session, running: false });
  }
  for (const id of Object.keys(before.ptySessionsById))
    if (!current.ptySessionsById[id]) next.delete(id);
  return Object.fromEntries(next);
}

export function removePtySession(
  map: Readonly<Record<string, PtySessionSummary>>,
  sessionId: string
): Readonly<Record<string, PtySessionSummary>> {
  const next = { ...map };
  delete next[sessionId];
  return next;
}

type ReplacementMap = ReadonlyMap<string, PtySessionSummary>;

function nextBinding(view: SessionView, replaced: ReplacementMap) {
  let changed = false;
  const tabs = view.workspaceTabs.map((tab) => {
    if (tab.kind !== "terminal" || !tab.targetId) return tab;
    const next = replaced.get(tab.targetId);
    if (!next || next.ownerSessionId !== view.activeSessionId) return tab;
    if (
      view.workspaceTabs.some(
        (item) => item.kind === "terminal" && item.targetId === next.sessionId
      )
    )
      return tab;
    changed = true;
    return { ...tab, targetId: next.sessionId };
  });
  if (changed) return tabs;
  return view.workspaceTabs;
}

function replacementAllowed(before: PtySessionSummary | undefined, next: PtySessionSummary) {
  if (!before?.ownerSessionId || before.profile !== "sandboxed" || before.hasInput) return false;
  if (!next.running || next.profile !== "sandboxed" || !next.hasInput) return false;
  return before.ownerSessionId === next.ownerSessionId && before.projectId === next.projectId;
}

export function terminalListPatch(
  before: StaveState,
  current: StaveState,
  received: readonly PtySessionSummary[],
  project?: string
) {
  const ptySessionsById = mergeTerminalList(before, current, received, project);
  const replaced = new Map<string, PtySessionSummary>();
  for (const next of received) {
    const prior = next.replacesSessionId;
    if (!prior || ptySessionsById[prior]?.running || !ptySessionsById[next.sessionId]?.running)
      continue;
    if (!replacementAllowed(current.ptySessionsById[prior], next)) continue;
    replaced.set(prior, next);
    delete ptySessionsById[prior];
  }
  if (!replaced.size) return { ptySessionsById };
  return { ptySessionsById, ...rebindViews(current, replaced) };
}

function rebindViews(current: StaveState, replaced: ReplacementMap) {
  const backgroundViews = new Map(current.backgroundViews);
  for (const [key, view] of backgroundViews) {
    const workspaceTabs = nextBinding(view, replaced);
    if (workspaceTabs !== view.workspaceTabs) backgroundViews.set(key, { ...view, workspaceTabs });
  }
  return { backgroundViews, workspaceTabs: nextBinding(current, replaced) };
}
