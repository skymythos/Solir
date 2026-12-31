import { loadPanel } from "./panelStorage";
import { initialSessionView } from "./initialSessionView";
import { panelKeyForSession } from "./projectSessions";
import type { StaveStoreApi } from "./types";
import type { ViewStorage } from "./viewTypes";

export function restorePinnedPanels(store: StaveStoreApi, storage?: ViewStorage) {
  if (!storage) return;
  const state = store.getState();
  const projects = new Map(state.projects.map((p) => [p.id, p]));
  const backgroundViews = new Map(state.backgroundViews);
  for (const session of state.sessions) {
    const key = panelKeyForSession(session, projects);
    if (!key || key === state.sessionViewKey || backgroundViews.has(key)) continue;
    const panel = loadPanel(storage, key);
    if (!panel.workspaceTabs.some((t) => t.pinned)) continue;
    const activeProjectId = session.projectId ?? null;
    const target = { ...state, activeSessionId: session.id, activeProjectId };
    backgroundViews.set(key, initialSessionView(target, panel, session, { storage, key }));
  }
  if (state.backgroundViews.size !== backgroundViews.size) store.setState({ backgroundViews });
}
