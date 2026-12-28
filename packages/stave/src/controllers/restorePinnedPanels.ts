import { loadPanel } from "../state/panelStorage";
import { initialSessionView } from "../state/initialSessionView";
import { panelKeyForSession } from "../state/projectSessions";
import type { ControllerContext } from "./types";

export function restorePinnedPanels(ctx: ControllerContext) {
  if (!ctx.viewStorage) return;
  const state = ctx.store.getState();
  const projects = new Map(state.projects.map((p) => [p.id, p]));
  const backgroundViews = new Map(state.backgroundViews);
  for (const session of state.sessions) {
    const key = panelKeyForSession(session, projects);
    if (!key || key === state.sessionViewKey || backgroundViews.has(key)) continue;
    const panel = loadPanel(ctx.viewStorage, key);
    if (!panel.workspaceTabs.some((t) => t.pinned)) continue;
    backgroundViews.set(
      key,
      initialSessionView(state, panel, session, { storage: ctx.viewStorage, key })
    );
  }
  if (state.backgroundViews.size !== backgroundViews.size) ctx.store.setState({ backgroundViews });
}
