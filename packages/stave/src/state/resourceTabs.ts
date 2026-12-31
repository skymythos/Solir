import type { StaveState, StaveStoreApi } from "./types";
import { projectWorkspaceRoot } from "../types/threadPanel";
import type { WorkspaceTabDescriptor } from "../types/workspace";
import type { SessionView } from "./viewTypes";
import { updateSessionView } from "./sessionView";
import {
  closeWorkspaceTabWithOpenerFocus,
  upsertWorkspaceTabLocal,
  detachedTabId,
} from "./workspaceTabs";

type ResourceKind = "browser" | "terminal";

function resourceTab(
  view: SessionView,
  kind: ResourceKind,
  targetId: string,
  origin: StaveState
): WorkspaceTabDescriptor {
  const matching = view.workspaceTabs.find((t) => t.kind === kind && t.targetId === targetId);
  if (matching) return matching;
  const slot = view.workspaceTabs.find(
    (t) => t.id === origin.activeWorkspaceTabId && t.kind === kind && !t.targetId
  );
  if (slot) return { ...slot, targetId, isPreview: false };
  return {
    id: `${kind}:${targetId}`,
    kind,
    targetId,
    title: kind,
    order: view.workspaceTabs.length,
    openerTabId: origin.activeWorkspaceTabId || undefined,
  };
}

export function bindResourceTab(
  store: StaveStoreApi,
  origin: StaveState,
  kind: ResourceKind,
  targetId: string
) {
  updateSessionView(store, origin.sessionViewKey, (view) => {
    const tab = resourceTab(view, kind, targetId, origin);
    const workspaceTabs = upsertWorkspaceTabLocal(view.workspaceTabs, tab);
    let toolViews = view.toolViews;
    if (
      kind === "browser" &&
      origin.browserDeviceDefault &&
      !view.workspaceTabs.some((item) => item.targetId === targetId && item.kind === kind)
    ) {
      toolViews = new Map(view.toolViews).set(tab.id, {
        ...view.toolViews.get(tab.id),
        previewEnabled: true,
      });
    }
    if (
      origin.activeWorkspaceTabId !== view.activeWorkspaceTabId ||
      origin.workspaceLayoutMode !== view.workspaceLayoutMode
    )
      return { workspaceTabs, toolViews };
    let workspaceLayoutMode = view.workspaceLayoutMode;
    if (workspaceLayoutMode === "chat") workspaceLayoutMode = "split";
    return {
      workspaceTabs,
      toolViews,
      workspaceLayoutMode,
      activeWorkspaceTabId: tab.id,
      workbenchDrawerOpen: true,
    };
  });
}

export function removeResourceTab(
  store: StaveStoreApi,
  key: string,
  kind: ResourceKind,
  targetId: string
) {
  updateSessionView(store, key, (view) => {
    const tab = view.workspaceTabs.find((t) => t.kind === kind && t.targetId === targetId);
    if (!tab) return;
    const result = closeWorkspaceTabWithOpenerFocus(
      view.workspaceTabs,
      view.activeWorkspaceTabId,
      tab.id
    );
    let workspaceLayoutMode = view.workspaceLayoutMode;
    if (!result.activeTabId) workspaceLayoutMode = "chat";
    return {
      workspaceTabs: result.tabs,
      activeWorkspaceTabId: result.activeTabId ?? "",
      workspaceLayoutMode,
    };
  });
}

export function isBoundResource(
  state: Pick<StaveState, "workspaceTabs" | "detachedTabIds" | "activeSessionId">,
  kind: ResourceKind,
  targetId: string
): boolean {
  return state.workspaceTabs.some(
    (t) =>
      t.kind === kind &&
      t.targetId === targetId &&
      !state.detachedTabIds.includes(detachedTabId(state.activeSessionId, t.id))
  );
}

export function activeWorkspaceDir(state: StaveState): string {
  const session = state.sessions.find((s) => s.id === state.activeSessionId);
  if (session?.workspaceId && !session.parentSessionId) {
    const root = projectWorkspaceRoot(state, session);
    if (!root) return "";
    if (root.worktreePath) return root.worktreePath;
  }
  if (session?.worktreePath) return session.worktreePath;
  return state.projects.find((p) => p.id === state.activeProjectId)?.dir ?? "";
}
