import { documentText, documentValues } from "../types/officeDocument";
import { isClefRpcError } from "../clef/errors";
import { StatusCode, ClefOp, ReadFileRequestSchema, ReadFileResponseSchema } from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { canonicalFilePath } from "../types/workspace";
import {
  type FileDocument,
  completeEditable,
  EMPTY_FILE,
  protectedFile,
} from "../types/fileDocument";
import { fileTab, openDocument } from "../state/fileDocuments";
import { updateSessionView } from "../state/sessionView";
import type { StaveState } from "../state/types";
import type { WorkspaceTabDescriptor } from "../types/workspace";
import type { SessionView } from "../state/viewTypes";
import { detachedTabId, promotePreviewTab } from "../state/workspaceTabs";
import { formatKnowledgeError } from "./projectMemoryHelpers";
import type { ControllerContext } from "./types";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";

export function patchDocument(view: SessionView, tabId: string, doc: FileDocument) {
  const documents = new Map(view.documents);
  documents.set(tabId, doc);
  return { documents };
}

export function editDocument(ctx: ControllerContext, intent: ParsedIntentByKind<"file.edit">) {
  const { viewKey, tabId, content } = intent;
  updateSessionView(ctx.store, viewKey, (view) => {
    const doc = view.documents.get(tabId);
    if (!doc || !completeEditable(doc)) return;
    if (doc.document && !documentValues(doc.document, content)) return;
    let draft: string | undefined = content;
    if (!doc.saving && doc.content === content) draft = undefined;
    return {
      ...patchDocument(view, tabId, {
        ...doc,
        draft,
        reveal: undefined,
        highlightLine: null,
        viewer: undefined,
      }),
      workspaceTabs: promotePreviewTab(view.workspaceTabs, tabId),
    };
  });
}

export function finishRequest(
  ctx: ControllerContext,
  key: string,
  tabId: string,
  request: {
    readonly id: string;
    readonly apply: (file: FileDocument) => FileDocument;
  }
) {
  updateSessionView(ctx.store, key, (view) => {
    const current = view.documents.get(tabId);
    if (!current || current.requestId !== request.id) return;
    return patchDocument(view, tabId, request.apply(current));
  });
}

function rawPayload(bytes: Uint8Array) {
  if (!bytes.length) return null;
  return new Uint8Array(bytes);
}

function readFailure(err: unknown) {
  const error = formatKnowledgeError(err, "Failed to read file");
  const missing =
    (isClefRpcError(err) && err.code === StatusCode.NOT_FOUND) ||
    /\b(?:ENOENT|no such file or directory|file does not exist)\b/i.test(error);
  return { error, missing };
}

async function loadDocument(
  ctx: ControllerContext,
  tab: WorkspaceTabDescriptor,
  doc: FileDocument
) {
  const state = ctx.store.getState();
  const { projectId, path, requestId } = doc;
  const sessionId = resolveWorkspaceSessionId(state, projectId, undefined);
  const complete = (patch: Partial<FileDocument>) =>
    finishRequest(ctx, state.sessionViewKey, tab.id, {
      id: requestId,
      apply: (file) => {
        if (file.draft !== undefined || file.saving) return { ...file, loading: false };
        return { ...file, error: null, ...patch, loading: false };
      },
    });
  if (!projectId) return complete({ error: "No active project selected" });
  if (state.activeProjectId && state.activeProjectId !== projectId)
    return complete({ error: "Project unavailable" });
  try {
    const res = await ctx.clef.call({
      op: ClefOp.PROJECT_READ_FILE,
      reqSchema: ReadFileRequestSchema,
      reqInit: {
        projectId,
        sessionId,
        relPath: path,
        includeDocument: /\.(xlsx|docx)$/i.test(path),
      },
      resSchema: ReadFileResponseSchema,
    });
    if (res.relPath && res.relPath !== path) return complete({ error: "File target changed" });
    complete({
      document: res.document,
      content: fileContent(res.document, res.content),
      revision: res.revision || null,
      mediaType: res.mediaType || null,
      isBinary: res.isBinary,
      totalSize: Number(res.totalSize),
      missing: false,
      truncated: res.truncated,
      redacted: res.redacted,
      rawBytes: rawPayload(res.rawBytes),
    });
  } catch (err) {
    complete(readFailure(err));
  }
}

function makeFile(projectId: string, path: string, line?: number): FileDocument {
  return {
    ...EMPTY_FILE,
    projectId,
    path,
    highlightLine: line ?? null,
    loading: true,
    requestId: globalThis.crypto.randomUUID(),
  };
}

export async function readProjectFile(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"project.readFile">
) {
  const state = ctx.store.getState();
  const projectId = intent.projectId ?? state.activeProjectId ?? "";
  const tab = fileTab(state, projectId, intent.path);
  if (state.detachedTabIds.includes(detachedTabId(state.activeSessionId, tab.id))) {
    ctx.store.setState({
      activeWorkspaceTabId: tab.id,
      workspaceLayoutMode: "split",
      workbenchDrawerOpen: true,
    });
    return;
  }
  const previous = state.documents.get(tab.id);
  if (previous && protectedFile(state, tab.id)) {
    ctx.store.setState(
      openDocument(state, tab, { ...previous, highlightLine: intent.line ?? null })
    );
    return;
  }
  const doc = makeFile(projectId, intent.path, intent.line);
  ctx.store.setState(openDocument(state, tab, doc));
  await loadDocument(ctx, tab, doc);
}

function restoreActiveFile(ctx: ControllerContext, state: StaveState) {
  const tab = state.workspaceTabs.find((t) => t.id === state.activeWorkspaceTabId);
  if (tab?.kind !== "files" || tab.turn || !tab.targetId || state.documents.has(tab.id)) return;
  if (state.detachedTabIds.includes(detachedTabId(state.activeSessionId, tab.id))) return;
  const path = canonicalFilePath(tab.targetId);
  const doc = makeFile(tab.projectId ?? state.activeProjectId ?? "", path);
  ctx.store.setState(patchDocument(state, tab.id, doc));
  if (!path) {
    ctx.store.setState(
      patchDocument(state, tab.id, { ...doc, error: "Invalid file target", loading: false })
    );
    return;
  }
  void loadDocument(ctx, tab, doc);
}

function refreshChangedDocuments(ctx: ControllerContext, state: StaveState, prev: StaveState) {
  const before = new Map(prev.diffs.map((d) => [d.path, d.patch]));
  const after = new Map(state.diffs.map((d) => [d.path, d.patch]));
  for (const tab of state.workspaceTabs) {
    const file = state.documents.get(tab.id);
    if (!file || file.conflict || protectedFile(state, tab.id)) continue;
    if (file.projectId !== state.activeProjectId || before.get(file.path) === after.get(file.path))
      continue;
    const current = ctx.store.getState();
    if (current.sessionViewKey !== state.sessionViewKey || current.documents.get(tab.id) !== file)
      continue;
    const next = { ...file, requestId: crypto.randomUUID(), viewer: undefined, loading: true };
    ctx.store.setState(patchDocument(current, tab.id, next));
    void loadDocument(ctx, tab, next);
  }
}

export function attachFileRestoration(ctx: ControllerContext) {
  return ctx.store.subscribe((state, prev) => {
    if (
      state.diffs !== prev.diffs &&
      state.sessionViewKey === prev.sessionViewKey &&
      state.documents.size
    ) {
      refreshChangedDocuments(ctx, state, prev);
    }
    if (!state.workbenchOpen || state.workbenchTab !== "files") return;
    if (
      prev.workbenchOpen &&
      prev.detachedTabIds === state.detachedTabIds &&
      prev.workspaceTabs === state.workspaceTabs &&
      prev.activeWorkspaceTabId === state.activeWorkspaceTabId
    )
      return;
    restoreActiveFile(ctx, state);
  });
}

function fileContent(model: import("@solir/protocol").OfficeDocument | undefined, content: string) {
  if (model) return documentText(model);
  return content;
}
