import { loadTurnFile } from "./turnFile";
import { loadMedia } from "./reviewMedia";
import { saveFileCopy } from "./fileCopy";
import { createFileSearch, endSearch } from "./fileSearch";
import { browseFiles } from "./workspaceTree";
import { ClefOp, ReadFileRequestSchema, ReadFileResponseSchema } from "@solir/protocol";
import type { ParsedIntentRegistry, ParsedIntentByKind } from "../intents";
import { expandReview, loadReview } from "./reviewController";
import { selectedFile, completeText } from "../state/fileDocuments";
import { updateSessionView } from "../state/sessionView";
import type { AttributionRead } from "../state/toolViews";
import type { ControllerContext } from "./types";
import { finishRequest } from "./workspaceDocuments";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";

export type ToolHandlers = Pick<
  ParsedIntentRegistry,
  | "tool.adjust"
  | "files.search"
  | "files.endSearch"
  | "files.browse"
  | "file.saveCopy"
  | "review.compose"
  | "review.read"
  | "review.context"
  | "review.media"
  | "review.snapshot"
  | "file.attribution"
>;

function adjust(
  ctx: ControllerContext,
  { viewKey, tabId, options }: ParsedIntentByKind<"tool.adjust">
) {
  updateSessionView(ctx.store, viewKey, (view) => {
    const tab = view.workspaceTabs.find((item) => item.id === tabId);
    if (!tab) return;
    const toolViews = new Map(view.toolViews);
    toolViews.set(tabId, { ...toolViews.get(tabId), ...options });
    if (options.source && tab.kind === "diff" && !tab.turn) {
      const workspaceTabs = view.workspaceTabs.map((row) => {
        if (row !== tab) return row;
        return { ...tab, lastTurn: options.source === "last-turn" };
      });
      return { workspaceTabs, toolViews };
    }
    if (tab.kind !== "files" || !tab.isPreview || !options.fileNote?.comment.trim())
      return { toolViews };
    return {
      toolViews,
      workspaceTabs: view.workspaceTabs.map((item) => {
        if (item !== tab) return item;
        return { ...item, isPreview: false };
      }),
    };
  });
}

function canAttribute(file: ReturnType<typeof selectedFile>) {
  return (
    file.revision &&
    file.draft === undefined &&
    !file.saving &&
    completeText(file) &&
    file.attribution !== "loading"
  );
}

async function loadAttribution(ctx: ControllerContext) {
  const state = ctx.store.getState();
  const document = selectedFile(state);
  if (!canAttribute(document)) return;
  const { revision, projectId, path, requestId } = document;
  const finish = (result: AttributionRead) =>
    finishRequest(ctx, state.sessionViewKey, state.activeWorkspaceTabId, {
      id: requestId,
      apply: (file) => {
        if (file.revision !== revision) return file;
        return { ...file, attribution: result };
      },
    });
  finish("loading");
  const sessionId = resolveWorkspaceSessionId(state, projectId, undefined);
  try {
    const response = await ctx.clef.call({
      op: ClefOp.PROJECT_READ_FILE,
      reqSchema: ReadFileRequestSchema,
      resSchema: ReadFileResponseSchema,
      reqInit: { projectId, sessionId, relPath: path, includeAttribution: true },
    });
    if (response.relPath !== path || response.revision !== revision) return finish("failed");
    if (!response.attribution.length) return finish("unavailable");
    finish(
      response.attribution.map((span) => ({
        start: span.startLine,
        count: span.count,
        author: span.author,
        commit: span.commitId,
        timestamp: Number(span.timestamp),
        summary: span.summary,
      }))
    );
  } catch {
    finish("failed");
  }
}

export function createToolHandlers(ctx: ControllerContext): ToolHandlers {
  return {
    "review.snapshot": ({ tabId }) => loadTurnFile(ctx, tabId),
    "tool.adjust": (intent) => adjust(ctx, intent),
    "review.media": ({ path }) => loadMedia(ctx, path),
    "review.context": (intent) => expandReview(ctx, intent),
    "review.compose": ({ target, comment }) => {
      const prev = ctx.store.getState().reviewDraft;
      if (target === null) return ctx.store.setState({ reviewDraft: undefined });
      const current = target ?? prev?.target;
      if (current) ctx.store.setState({ reviewDraft: { target: current, comment } });
    },
    "files.search": createFileSearch(ctx),
    "files.endSearch": (intent) => endSearch(ctx, intent),
    "files.browse": (intent) => browseFiles(ctx, intent),
    "file.saveCopy": (intent) => saveFileCopy(ctx, intent.path),
    "review.read": () => loadReview(ctx),
    "file.attribution": () => loadAttribution(ctx),
  };
}
