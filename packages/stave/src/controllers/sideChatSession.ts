import { toggleWorkbench } from "./workspaceTabsController";
import { requestSession, resolveCreateSessionEnvFields } from "./connectorSendHelper";
import { updateSessionView } from "../state/sessionView";
import type { ControllerContext } from "./types";
export async function sideChatSession(ctx: ControllerContext) {
  if (ctx.store.getState().workbenchTab !== "sidechat") toggleWorkbench(ctx, "sidechat");
  const state = ctx.store.getState();
  const tab = state.workspaceTabs.find((item) => item.id === state.activeWorkspaceTabId);
  if (!tab || tab.kind !== "sidechat") throw new Error("Side chat is unavailable");
  const existing = state.sessions.find((s) => s.id === tab.targetId && !s.archived);
  if (
    tab.targetId &&
    (!existing ||
      existing.id === state.activeSessionId ||
      (existing.sideChat && existing.parentSessionId !== state.activeSessionId))
  )
    throw new Error("Side chat expired");
  if (existing) return existing;
  const created = await requestSession(
    ctx,
    {
      title: ctx.i18n.t("web:tabs.sideChat"),
      toolId: state.selectedCli,
      model: state.selectedModel,
      effort: state.selectedEffort,
      ...resolveCreateSessionEnvFields(state, undefined, undefined, ""),
    },
    JSON.stringify([state.sessionViewKey, tab.id])
  );
  updateSessionView(ctx.store, state.sessionViewKey, (view) => ({
    workspaceTabs: view.workspaceTabs.map((item) => {
      if (item.id !== tab.id || item.kind !== "sidechat") return item;
      return { ...item, targetId: created.id };
    }),
  }));
  return created;
}
