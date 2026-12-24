import type { ToolOptions } from "./toolViews";
import type { WorkspaceTabDescriptor, FileDocument, SessionView } from "./viewTypes";
import type { StaveState } from "./types";
import { detachedTabId, upsertWorkspaceTabLocal } from "./workspaceTabs";

export const EMPTY_FILE: FileDocument = {
  path: "",
  projectId: "",
  requestId: "",
  content: null,
  revision: null,
  mediaType: null,
  rawBytes: null,
  isBinary: false,
  truncated: false,
  loading: false,
  saving: false,
  error: null,
  conflict: null,
  highlightLine: null,
};

export function selectedFile(view: SessionView): FileDocument {
  return view.documents.get(view.activeWorkspaceTabId) ?? EMPTY_FILE;
}

type Payload = Pick<
  FileDocument,
  "truncated" | "redacted" | "isBinary" | "rawBytes" | "content" | "document"
>;
export function completeFile(file: Payload) {
  if (file.truncated || file.redacted) return false;
  if (file.document) return !!file.document.sections.length && file.content !== null;
  if (file.isBinary) return !!file.rawBytes?.byteLength;
  return file.content !== null;
}

export function completeEditable(file: Payload) {
  return (!file.isBinary || !!file.document) && completeFile(file);
}

export function completeText(file: Payload) {
  return !file.isBinary && completeFile(file);
}

export function protectedFile(view: SessionView, tabId: string): boolean {
  const file = view.documents.get(tabId);
  return (
    file?.draft !== undefined ||
    Boolean(file?.saving || view.toolViews.get(tabId)?.fileNote?.comment.trim())
  );
}

export function canonicalFilePath(raw: string): string {
  const normalized = raw.trim().replaceAll("\\", "/");
  if (normalized.startsWith("/") || /^[a-z]:/i.test(normalized) || normalized.includes("\0"))
    return "";
  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (part === "..") return "";
    if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}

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
