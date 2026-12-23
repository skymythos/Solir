import {
  ClefOp,
  CodeNavigationRequestSchema,
  CodeNavigationResponseSchema,
  NavigationSettingsRequestSchema,
  NavigationSettingsResponseSchema,
  type CodeNavigationResponse,
} from "@solir/protocol";
import type { ControllerContext } from "./types";
import { completeText, selectedFile } from "../state/fileDocuments";
import { navigationChanged, type NavigationQuery } from "../state/codeNavigation";
import type { ParsedIntentRegistry } from "../intents";
import { chooseLocation, currentPoint, moveHistory, updateNavigation } from "./navigationHistory";

type Handlers = Pick<
  ParsedIntentRegistry,
  | "navigation.settings"
  | "navigation.query"
  | "navigation.choose"
  | "navigation.history"
  | "navigation.dismiss"
>;
type Query = Parameters<Handlers["navigation.query"]>[0];
type Settings = Parameters<Handlers["navigation.settings"]>[0];

async function cancelRequest(ctx: ControllerContext, requestId: string) {
  try {
    await ctx.clef.call({
      op: ClefOp.CODE_NAVIGATION,
      reqSchema: CodeNavigationRequestSchema,
      reqInit: { requestId, action: "cancel" },
      resSchema: CodeNavigationResponseSchema,
      timeoutMs: 3000,
    });
  } catch {
    return;
  }
}

function statusOnly({ status, language, server, capabilities, progress }: CodeNavigationResponse) {
  return { status, language, server, capabilities, progress };
}

function directLocation(action: Query["action"], reply: CodeNavigationResponse) {
  if (reply.incomplete) return -1;
  if (action !== "references") {
    if (reply.locations.length === 1) return 0;
    return -1;
  }
  const uses = reply.locations.filter((row) => row.usage !== "declaration");
  if (uses.length !== 1) return -1;
  return reply.locations.indexOf(uses[0]!);
}

function sameOrigin(
  point: NavigationQuery["origin"],
  { line, character, path, revision }: NavigationQuery["origin"]
) {
  return (
    point.line === line &&
    point.character === character &&
    point.path === path &&
    point.revision === revision
  );
}

function referenceRefresh(query: NavigationQuery, previous?: NavigationQuery): NavigationQuery {
  if (query.action !== "references" || previous?.action !== "references") return query;
  if (previous.error || !previous.reply?.locations.length) return query;
  if (!sameOrigin(previous.origin, query.origin)) return query;
  return { ...query, reply: previous.reply, refresh: "pending" };
}

function failedQuery(query: NavigationQuery, error: string): NavigationQuery {
  if (query.refresh && ["timeout", "stopped", "busy", "failed"].includes(error))
    return { ...query, refresh: "failed" };
  return { id: query.id, origin: query.origin, action: query.action, error };
}

function publish(ctx: ControllerContext, query: NavigationQuery, reply: CodeNavigationResponse) {
  const state = ctx.store.getState().codeNavigation;
  if (state.query?.id !== query.id) return;
  const result = { id: query.id, origin: query.origin, action: query.action, reply };
  const response = statusOnly(reply);
  if (reply.status !== "ready") {
    updateNavigation(ctx, { query: failedQuery(query, reply.status), response });
    return;
  }
  if (query.action === "prepare") {
    updateNavigation(ctx, { query: undefined, response });
    return;
  }
  if (query.refresh && reply.incomplete && !reply.locations.length) {
    updateNavigation(ctx, { query: failedQuery(query, "failed"), response });
    return;
  }
  updateNavigation(ctx, { query: result, response });
  const index = directLocation(query.action, reply);
  if (index >= 0) return chooseLocation(ctx, result, index);
}

function navigationTarget(ctx: ControllerContext, action: Query["action"]) {
  const state = ctx.store.getState();
  const file = selectedFile(state);
  if (!state.capabilities.supportsLocalPty || file.projectId !== state.activeProjectId) return;
  if (!file.revision || !completeText(file) || !state.activeSessionId || !state.connected) return;
  let draft = file.draft;
  if (action === "status") draft = undefined;
  return {
    sessionId: state.activeSessionId,
    projectId: file.projectId,
    path: file.path,
    revision: file.revision,
    draft,
  };
}

function requestTimeout(path: string) {
  if (path.toLowerCase().endsWith(".swift")) return 40000;
  return 20000;
}

function queryController(ctx: ControllerContext) {
  let latest = "";
  function dismiss() {
    latest = "";
    const { query } = ctx.store.getState().codeNavigation;
    if (!query) return;
    if (query.refresh === "pending" || (!query.reply && !query.error))
      void cancelRequest(ctx, query.id);
    updateNavigation(ctx, { query: undefined });
  }
  async function run(intent: Query) {
    const state = ctx.store.getState();
    const target = navigationTarget(ctx, intent.action);
    if (!target) return;
    const { action, line, character } = intent;
    const checking = action === "status";
    if (checking && state.codeNavigation.query) return;
    dismiss();
    const id = crypto.randomUUID();
    latest = id;
    const query = referenceRefresh(
      { action, id, origin: currentPoint(state, line, character) },
      state.codeNavigation.query
    );
    if (!checking) updateNavigation(ctx, { query });
    try {
      const reply = await ctx.clef.call({
        op: ClefOp.CODE_NAVIGATION,
        reqSchema: CodeNavigationRequestSchema,
        reqInit: {
          ...target,
          action,
          line,
          character,
          requestId: id,
        },
        resSchema: CodeNavigationResponseSchema,
        timeoutMs: requestTimeout(target.path),
      });
      if (latest !== id) return;
      if (checking) return updateNavigation(ctx, { response: statusOnly(reply) });
      await publish(ctx, query, reply);
    } catch {
      if (latest !== id) return;
      if (checking)
        return updateNavigation(ctx, {
          response: { status: "failed", language: "", capabilities: [], progress: "" },
        });
      updateNavigation(ctx, { query: failedQuery(query, "failed") });
    }
  }
  function choose({ requestId, index }: Parameters<Handlers["navigation.choose"]>[0]) {
    const { query } = ctx.store.getState().codeNavigation;
    if (query?.id !== requestId || !query.reply?.locations[index]) return;
    if (query.refresh === "pending") {
      latest = "";
      void cancelRequest(ctx, requestId);
    }
    return chooseLocation(ctx, query, index);
  }
  const unsubscribe = ctx.store.subscribe((s, prev) => {
    if (!latest && !s.codeNavigation.query && !s.codeNavigation.response) return;
    if (navigationChanged(s, prev)) {
      dismiss();
      updateNavigation(ctx, { response: undefined });
      return;
    }
    if (s.codeNavigation.query && selectedFile(s).draft !== selectedFile(prev).draft) dismiss();
  });
  return {
    run,
    dismiss,
    choose,
    dispose() {
      unsubscribe();
      dismiss();
    },
  };
}

function settingsController(ctx: ControllerContext, queries: ReturnType<typeof queryController>) {
  let seq = 0;
  return async function settings(intent: Settings) {
    if (!ctx.store.getState().capabilities.supportsLocalPty) return;
    const { action, projectId, language, path, enabled, serverKey } = intent;
    const state = ctx.store.getState().codeNavigation;
    if (state.saving && !["list", "discover"].includes(state.saving)) return;
    const token = ++seq;
    updateNavigation(ctx, { saving: action, settingsError: undefined });
    try {
      const reply = await ctx.clef.call({
        op: ClefOp.NAVIGATION_SETTINGS,
        reqSchema: NavigationSettingsRequestSchema,
        reqInit: { action, projectId, language, path, enabled, serverKey },
        resSchema: NavigationSettingsResponseSchema,
        timeoutMs: 10000,
      });
      if (token !== seq) return;
      updateNavigation(ctx, { saving: undefined, settings: reply });
      if (action === "list" || action === "discover") return;
      queries.dismiss();
      updateNavigation(ctx, { response: undefined });
      if (ctx.store.getState().activeTab !== "settings")
        await queries.run({ kind: "navigation.query", action: "status", line: 0, character: 0 });
    } catch {
      if (token === seq) updateNavigation(ctx, { saving: undefined, settingsError: action });
    }
  };
}

export function createNavigationController(ctx: ControllerContext) {
  const queries = queryController(ctx);
  const handlers: Handlers = {
    "navigation.query": queries.run,
    "navigation.dismiss": queries.dismiss,
    "navigation.settings": settingsController(ctx, queries),
    "navigation.choose": queries.choose,
    "navigation.history": ({ direction, line, character }) =>
      moveHistory(ctx, direction, currentPoint(ctx.store.getState(), line, character)),
  };
  return { handlers, dispose: queries.dispose };
}
