import type { SessionSummary } from "@solir/protocol";
import { restoreDraft } from "./draftStorage";
import { loadPanel } from "./panelStorage";
import { sessionViewKey } from "./projectSessions";
import { initialSessionView } from "./initialSessionView";
import type { StaveState, StaveStoreApi } from "./types";
import type { SessionView, ViewStorage } from "./viewTypes";

const noChanges: StaveState["diffs"] = [];
function projectChat(
  state: StaveState,
  view: SessionView,
  key: string,
  session: SessionSummary
): StaveState {
  if (state.sessionViewKey === key) return state;
  return {
    ...state,
    ...view,
    embeddedProjectThread: !session.sideChat,
    sessionViewKey: key,
    activeProjectId: session.projectId ?? null,
    isStreaming: Boolean(state.streamingBySession[session.id]),
    projectOverview: null,
    diffs: noChanges,
    gitStatus: null,
    workbenchOpen: false,
    workbenchDrawerOpen: false,
    activePtySessionId: null,
    activeBrowserTabId: null,
  };
}

function writeChat(state: StaveState, view: SessionView, key: string, patch: Partial<StaveState>) {
  const local: Partial<SessionView> = {};
  const global: Partial<StaveState> = {};
  for (const [name, value] of Object.entries(patch)) {
    if (
      [
        "activeSessionId",
        "isStreaming",
        "activeProjectId",
        "embeddedProjectThread",
        "sessionViewKey",
        "backgroundViews",
      ].includes(name)
    )
      continue;
    if (Object.hasOwn(view, name)) Reflect.set(local, name, value);
    else Reflect.set(global, name, value);
  }
  if (global.streamingBySession)
    Object.assign(global, {
      isStreaming: Boolean(global.streamingBySession[state.activeSessionId]),
    });
  if (!Object.keys(local).length) return global;
  const backgroundViews = new Map(state.backgroundViews);
  backgroundViews.set(key, { ...view, ...local });
  return { ...global, backgroundViews };
}

export function sideChatStore(
  store: StaveStoreApi,
  session: SessionSummary,
  storage?: ViewStorage
): StaveStoreApi {
  const initial = store.getState();
  const project = initial.projects.find((p) => p.id === session.projectId);
  const key = sessionViewKey(session, project, session.id, session.projectId ?? null);
  const fallback = {
    ...initialSessionView(initial, loadPanel(storage, key), session),
    ...restoreDraft(storage, key),
  };
  let last = initial;
  let snapshot = projectChat(last, last.backgroundViews.get(key) ?? fallback, key, session);
  function read(state: StaveState) {
    if (state !== last) {
      last = state;
      snapshot = projectChat(state, state.backgroundViews.get(key) ?? fallback, key, session);
    }
    return snapshot;
  }
  return {
    ...store,
    getState: () => read(store.getState()),
    getInitialState: () => read(initial),
    setState(update) {
      store.setState((state) => {
        if (
          !state.sessions.some(
            (item) =>
              item.id === session.id &&
              !item.archived &&
              item.projectId === session.projectId &&
              item.parentSessionId === session.parentSessionId
          )
        )
          return state;
        const current = read(state);
        let patch = update;
        if (typeof patch === "function") patch = patch(current);
        if (patch === current) return state;
        if (current === state) return patch;
        return writeChat(state, state.backgroundViews.get(key) ?? fallback, key, patch);
      });
    },
  };
}
