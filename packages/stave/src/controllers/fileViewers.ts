import {
  ClefOp,
  FileViewerRequestSchema,
  FileViewerResponseSchema,
  type FileViewerResponse,
} from "@solir/protocol";
import type { ControllerContext } from "./types";
import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { StaveState } from "../state/types";
import { fileHandlers, readyForViewer, type ViewerState } from "../types/fileViewers";
import { selectedFile } from "../types/fileDocument";
import { toolSession } from "../state/toolWorkspace";
import { finishRequest } from "./workspaceDocuments";

const commitViewer = "commit";
const viewerStatus = {
  builtin: "builtin",
  ask: "ask",
  ready: "ready",
  committed: "committed",
} as const;

type Handlers = Pick<ParsedIntentRegistry, "viewer.switch">;
type Selection = Parameters<Handlers["viewer.switch"]>[0];
const builtin: ViewerState = { status: "builtin", handler: "" };

function allowedSelection(handlers: ReturnType<typeof fileHandlers>, key?: string) {
  if (!key) return handlers.length > 0;
  return handlers.some((h) => h.key === key);
}

function targetFor(state: StaveState, intent: Selection) {
  const file = selectedFile(state);
  const sessionId = toolSession(state);
  if (!sessionId || !state.connected || !state.capabilities.supportsLocalPty) return;
  if (!readyForViewer(file) || file.requestId !== intent.requestId || !file.revision) return;
  const { path, revision, projectId } = file;
  if (projectId !== state.activeProjectId) return;
  const handlers = fileHandlers(state.plugins, path);
  if (!allowedSelection(handlers, intent.handler)) return;
  return { projectId, sessionId, path, revision };
}

function approval(file: ReturnType<typeof selectedFile>, intent: Selection) {
  const { viewer } = file;
  if (intent.action === "open") {
    if (viewer?.status !== "ask" || viewer.handler !== intent.handler) return;
    return { receipt: viewer.receipt, grant: intent.grant };
  }
  if (
    intent.action === "inspect" &&
    !intent.handler &&
    (viewer || file.highlightLine || file.reveal)
  )
    return;
  return {};
}

function renderResult(reply: FileViewerResponse, handler: string): ViewerState {
  if (reply.status === viewerStatus.builtin) return builtin;
  if (reply.status === viewerStatus.ask && handler && reply.receipt)
    return { status: "ask", handler, receipt: reply.receipt };
  if (reply.status === viewerStatus.ready && handler)
    return { status: "ready", handler, format: reply.format, content: reply.content };
  return { status: "failed", handler, reason: reply.status };
}

function writeViewer(ctx: ControllerContext, state: StaveState, viewer: ViewerState | undefined) {
  const { sessionViewKey, activeWorkspaceTabId } = state;
  const id = selectedFile(state).requestId;
  finishRequest(ctx, sessionViewKey, activeWorkspaceTabId, {
    id,
    apply: (doc) => ({ ...doc, viewer }),
  });
}

type Target = NonNullable<ReturnType<typeof targetFor>>;

function request(
  ctx: ControllerContext,
  target: Target,
  opts: { action: string; handler?: string; receipt?: string; grant?: string }
) {
  return ctx.clef.call({
    op: ClefOp.FILE_VIEWER,
    reqSchema: FileViewerRequestSchema,
    reqInit: { ...target, ...opts },
    resSchema: FileViewerResponseSchema,
  });
}

function hasHandler(state: StaveState, handler: string) {
  return fileHandlers(state.plugins, selectedFile(state).path).some((h) => h.key === handler);
}

function sameSelection(before: StaveState, next: StaveState, handler: string) {
  if (
    next.sessionViewKey !== before.sessionViewKey ||
    next.activeWorkspaceTabId !== before.activeWorkspaceTabId
  )
    return false;
  if (
    !next.connected ||
    next.workbenchOpen !== before.workbenchOpen ||
    next.activeTab !== before.activeTab
  )
    return false;
  const file = selectedFile(next);
  return (
    file.requestId === selectedFile(before).requestId &&
    readyForViewer(file) &&
    (!handler || hasHandler(next, handler))
  );
}

async function saveSelection(
  ctx: ControllerContext,
  target: Target,
  handler: string,
  receipt: string
) {
  try {
    const reply = await request(ctx, target, { action: commitViewer, handler, receipt });
    if (reply.status === viewerStatus.committed) return;
  } catch {
    return ctx.showToast(ctx.i18n.t("web:extension.preferenceFailed"));
  }
  ctx.showToast(ctx.i18n.t("web:extension.preferenceFailed"));
}

function shouldRemember(intent: Selection, result: ViewerState, current?: ViewerState) {
  return (
    intent.action === "open" &&
    intent.grant === "always" &&
    result.status === "ready" &&
    result === current
  );
}

function acceptResult(
  ctx: ControllerContext,
  target: Target,
  intent: Selection,
  reply: FileViewerResponse
) {
  const { handler = "" } = intent;
  const current = ctx.store.getState();
  const key = reply.handler || handler;
  if (
    reply.revision !== target.revision ||
    (key && !hasHandler(current, key)) ||
    (handler && key !== handler)
  )
    return writeViewer(ctx, current, builtin);
  const result = renderResult(reply, key);
  writeViewer(ctx, current, result);
  if (reply.receipt && shouldRemember(intent, result, selectedFile(ctx.store.getState()).viewer))
    return saveSelection(ctx, target, key, reply.receipt);
}

export function createFileViewerController(ctx: ControllerContext) {
  let pending: { state: StaveState; handler: string; loading: boolean } | undefined;
  async function select(intent: Selection) {
    const state = ctx.store.getState();
    const target = targetFor(state, intent);
    const consent = approval(selectedFile(state), intent);
    if (!target || !consent) return;
    const { action, handler = "" } = intent;
    const ticket = { state, handler, loading: action !== "builtin" };
    pending = ticket;
    if (action === "builtin") writeViewer(ctx, state, builtin);
    if (action !== "builtin") writeViewer(ctx, state, { status: "loading", handler });
    try {
      const reply = await request(ctx, target, { action, handler, ...consent });
      if (pending !== ticket) return;
      pending = undefined;
      return acceptResult(ctx, target, intent, reply);
    } catch {
      if (pending !== ticket) return;
      pending = undefined;
      if (action === "builtin") return ctx.showToast(ctx.i18n.t("web:extension.preferenceFailed"));
      writeViewer(ctx, state, { status: "failed", handler, reason: "failed" });
    }
  }
  const unsubscribe = ctx.store.subscribe((s, prev) => {
    if (!pending && s.plugins === prev.plugins && selectedFile(s) === selectedFile(prev)) return;
    if (pending && !sameSelection(pending.state, s, pending.handler)) {
      const { state, loading } = pending;
      pending = undefined;
      if (loading) return writeViewer(ctx, state, undefined);
    }
    const viewer = selectedFile(s).viewer;
    if (viewer?.handler && !hasHandler(s, viewer.handler)) writeViewer(ctx, s, undefined);
  });
  const handlers: Handlers = { "viewer.switch": select };
  return {
    handlers,
    dispose() {
      pending = undefined;
      unsubscribe();
    },
  };
}
