import type { WorkspaceTabDescriptor, FileDocument, SessionView } from "./viewTypes";
import { upsertWorkspaceTabLocal } from "./workspaceTabs";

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

export function protectedFile(view: SessionView, tabId: string): boolean {
  const file = view.documents.get(tabId);
  return file?.draft !== undefined || Boolean(file?.saving);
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

export function openDocument(view: SessionView, tab: WorkspaceTabDescriptor, doc: FileDocument) {
  const tabs = upsertWorkspaceTabLocal(view.workspaceTabs, tab);
  const documents = new Map(view.documents);
  for (const id of documents.keys()) {
    if (!tabs.some((t) => t.id === id)) documents.delete(id);
  }
  documents.set(tab.id, doc);
  let workspaceLayoutMode = view.workspaceLayoutMode;
  if (workspaceLayoutMode === "chat") workspaceLayoutMode = "split";
  return {
    workspaceTabs: tabs,
    activeWorkspaceTabId: tab.id,
    workspaceLayoutMode,
    workbenchDrawerOpen: true,
    documents,
  };
}
