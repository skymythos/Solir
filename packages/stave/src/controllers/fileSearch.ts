import { ClefOp, ListFilesRequestSchema, ListFilesResponseSchema } from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { canonicalFilePath } from "../types/workspace";
import type { FileSearch, FileSearchLine } from "../state/toolViews";
import { resolveWorkspaceSessionId } from "./workspaceOpsRefresh";
import type { ControllerContext } from "./types";

const recentQueries = 30;
const recentMasks = 20;
const maximumLine = 1048576;
const maximumMatchChars = 512;
const maximumBeforeChars = 100;
const maximumAfterChars = 244;
const maximumMatches = 100;

function recent(values: readonly string[] = [], next: string, limit: number) {
  if (!next.trim()) return values;
  return [...new Set([next, ...values])].slice(0, limit);
}

export function endSearch(
  ctx: ControllerContext,
  { id, remember }: ParsedIntentByKind<"files.endSearch">
) {
  ctx.store.setState((s) => {
    const active = s.fileSearch;
    if (active?.id !== id) return s;
    if (!remember || active.status !== "ready") return { fileSearch: undefined };
    const { fileMask, query } = active;
    const previous = s.searchRecall;
    return {
      fileSearch: undefined,
      searchRecall: {
        fileMask,
        queries: recent(previous?.queries, query, recentQueries),
        masks: recent(previous?.masks, fileMask.trim(), recentMasks),
      },
    };
  });
}

function validMatch(hit: FileSearchLine, directory: string) {
  if (!hit.path || canonicalFilePath(hit.path) !== hit.path) return false;
  if (directory && !hit.path.startsWith(directory + "/")) return false;
  return (
    hit.line >= 1 &&
    hit.line <= maximumLine &&
    !!hit.match &&
    hit.match.length <= maximumMatchChars &&
    hit.before.length <= maximumBeforeChars &&
    hit.after.length <= maximumAfterChars
  );
}

async function requestMatches(
  ctx: ControllerContext,
  projectId: string,
  sessionId: string | undefined,
  request: FileSearch
): Promise<FileSearch> {
  const { directory, query, fileMask } = request;
  const response = await ctx.clef.call({
    op: ClefOp.PROJECT_LIST_FILES,
    reqSchema: ListFilesRequestSchema,
    reqInit: { projectId, sessionId, relPath: directory, contentQuery: { query, fileMask } },
    resSchema: ListFilesResponseSchema,
  });
  const result = response.contentResults;
  if (!response.scoped || !result) return { ...request, status: "unsupported" };
  if (result.invalidMask) return { ...request, status: "invalidMask" };
  if (
    result.matches.length > maximumMatches ||
    !result.matches.every((hit) => validMatch(hit, directory))
  )
    return { ...request, status: "failed" };
  const { matches, limited, skipped } = result;
  return { ...request, status: "ready", matches, limited, skipped };
}

export function createFileSearch(ctx: ControllerContext) {
  let running: Promise<void> | undefined;
  return async ({
    id,
    viewKey,
    query,
    fileMask,
    directory,
  }: ParsedIntentByKind<"files.search">) => {
    const state = ctx.store.getState();
    const projectId = state.activeProjectId;
    if (!projectId || state.sessionViewKey !== viewKey) return;
    const sessionId = resolveWorkspaceSessionId(state, projectId, undefined);
    const loading: FileSearch = {
      id,
      query,
      fileMask,
      directory,
      status: "loading",
      matches: [],
      limited: false,
      skipped: false,
    };
    ctx.store.setState({ fileSearch: loading });
    function current() {
      const s = ctx.store.getState();
      return (
        s.sessionViewKey === viewKey && s.fileSearch === loading && s.activeProjectId === projectId
      );
    }
    if (running) await running;
    if (!current()) return;
    running = requestMatches(ctx, projectId, sessionId, loading)
      .catch((): FileSearch => ({ ...loading, status: "failed" }))
      .then((fileSearch) => {
        if (current()) ctx.store.setState({ fileSearch });
      });
    await running;
  };
}
