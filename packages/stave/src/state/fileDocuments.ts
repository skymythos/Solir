import type { ToolOptions } from "../types/toolOptions";
import type { WorkspaceTabDescriptor } from "../types/workspace";
import type { FileDocument } from "../types/fileDocument";
import type { SessionView } from "./viewTypes";
import type { StaveState } from "./types";
import { detachedTabId, upsertWorkspaceTabLocal } from "./workspaceTabs";

export function fileTab(
  view: SessionView,
  projectId: string,
  path: string
): WorkspaceTabDescriptor {
  const existing = view.workspaceTabs.find(
    (tab) =>
      tab.kind === "files" &&
      !tab.turn &&
      tab.targetId === path &&
      (!tab.projectId || tab.projectId === projectId)
  );
  if (existing) return existing;
  const active = view.workspaceTabs.find((tab) => tab.id === view.activeWorkspaceTabId);
  const preview = view.workspaceTabs.find((tab) => tab.kind === "files" && tab.isPreview);
  let openerTabId = active?.id;
  if (active && active.id === preview?.id) openerTabId = preview.openerTabId;
  return {
    id: `file:${globalThis.crypto.randomUUID()}`,
    kind: "files",
    targetId: path,
    projectId: projectId || undefined,
    title: path.split("/").at(-1) || path,
    order: view.workspaceTabs.length,
    isPreview: true,
    openerTabId,
  };
}

function fileTreeOptions(view: SessionView, targetId: string) {
  const active = view.workspaceTabs.find((tab) => tab.id === view.activeWorkspaceTabId);
  if (active?.kind !== "files" || active.id === targetId) return view.toolViews;
  const previous = view.toolViews.get(active.id);
  const {
    tree = !active.targetId,
    treeWidth,
    treeFilter,
    folded,
    changedOnly,
    hideGenerated,
  } = previous ?? {};
  if (!tree && !previous) return view.toolViews;
  const next = new Map(view.toolViews);
  next.set(targetId, {
    ...next.get(targetId),
    tree,
    treeWidth,
    treeFilter,
    folded,
    changedOnly,
    hideGenerated,
  });
  return next;
}

export function openDocument(view: SessionView, tab: WorkspaceTabDescriptor, doc: FileDocument) {
  const tabs = upsertWorkspaceTabLocal(view.workspaceTabs, tab);
  const documents = new Map(view.documents);
  for (const id of documents.keys()) {
    if (!tabs.some((t) => t.id === id)) documents.delete(id);
  }
  documents.set(tab.id, doc);
  let toolViews = fileTreeOptions(view, tab.id);
  if (doc.highlightLine && toolViews.get(tab.id)?.mode !== "split") {
    const settings: ToolOptions = { ...toolViews.get(tab.id), mode: "source" };
    toolViews = new Map(toolViews).set(tab.id, settings);
  }
  let workspaceLayoutMode = view.workspaceLayoutMode;
  if (workspaceLayoutMode === "chat") workspaceLayoutMode = "split";
  return {
    workspaceTabs: tabs,
    toolViews,
    activeWorkspaceTabId: tab.id,
    workspaceLayoutMode,
    workbenchDrawerOpen: true,
    documents,
  };
}

export function retainFileClose(state: StaveState) {
  const pending = state.fileClose;
  if (!pending) return state;
  const { viewKey, file, tabId, note } = pending;
  if (
    state.sessionViewKey === viewKey &&
    state.workbenchOpen &&
    state.workbenchTab === "files" &&
    state.activeWorkspaceTabId === tabId &&
    state.documents.get(tabId) === file &&
    state.toolViews.get(tabId)?.fileNote === note &&
    !state.detachedTabIds.includes(detachedTabId(state.activeSessionId, tabId))
  )
    return state;
  return { ...state, fileClose: undefined };
}
