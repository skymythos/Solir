import { canCloseInGroup } from "../state/tabSafety";
import {
  closeWorkspaceTabs,
  pushClosedTabUndo,
  WORKSPACE_CHAT_HOME_TAB_ID,
} from "../state/workspaceTabs";
import type { StaveState } from "../state/types";
import { protectedFile } from "../types/fileDocument";
import type { ControllerContext } from "./types";

export function promptFileClose(ctx: ControllerContext, tabId: string) {
  const state = ctx.store.getState();
  const file = state.documents.get(tabId);
  if (!file || file.saving || state.activeWorkspaceTabId !== tabId || !protectedFile(state, tabId))
    return false;
  if (state.fileClose) return true;
  const note = state.toolViews.get(tabId)?.fileNote;
  ctx.store.setState({
    fileClose: {
      tabId,
      token: globalThis.crypto.randomUUID(),
      file,
      note,
      viewKey: state.sessionViewKey,
    },
  });
  return true;
}

export function resolveFileClose(ctx: ControllerContext, token: string, discard: boolean) {
  const state = ctx.store.getState();
  const pending = state.fileClose;
  if (!pending || pending.token !== token) return;
  if (!discard) return ctx.store.setState({ fileClose: undefined });
  commitClose(ctx, state, new Set([pending.tabId]));
}

export function closeMany(ctx: ControllerContext, viewKey: string, tabIds: readonly string[]) {
  const state = ctx.store.getState();
  if (viewKey !== state.sessionViewKey || !state.workbenchOpen) return;
  const requested = new Set(tabIds);
  const tabs = state.workspaceTabs.filter(
    (tab) => requested.has(tab.id) && canCloseInGroup(state, tab)
  );
  commitClose(ctx, state, new Set(tabs.map((t) => t.id)));
}

const skipSideClose = "solir.sidechat.skipClose";

export function resolveSideClose(
  ctx: ControllerContext,
  intent: import("../intents/parseTypes").ParsedIntentByKind<"sidechat.close">
) {
  const state = ctx.store.getState();
  const pending = state.sideClose;
  if (!pending || pending.token !== intent.token) return;
  ctx.store.setState({ sideClose: undefined });
  if (
    !intent.discard ||
    pending.viewKey !== state.sessionViewKey ||
    pending.draft !== state.sideChatDraft
  )
    return;
  if (pending.tabs.some((tab) => !state.workspaceTabs.includes(tab))) return;
  if (intent.skip) ctx.native.storage.setString(skipSideClose, "true");
  commitClose(ctx, state, new Set(pending.tabs.map((tab) => tab.id)), true);
}

function closedFocus(prev: StaveState, result: ReturnType<typeof closeWorkspaceTabs>) {
  let mode = prev.workspaceLayoutMode;
  let active = result.activeTabId ?? "";
  if (!active) mode = "chat";
  if (mode === "full" && prev.activeWorkspaceTabId === WORKSPACE_CHAT_HOME_TAB_ID)
    active = WORKSPACE_CHAT_HOME_TAB_ID;
  return { activeWorkspaceTabId: active, workspaceLayoutMode: mode };
}
export function commitClose(
  ctx: ControllerContext,
  prev: StaveState,
  ids: ReadonlySet<string>,
  confirmed = false
) {
  const tabs = prev.workspaceTabs.filter((tab) => ids.has(tab.id));
  const temporary =
    prev.sideChatDraft && tabs.some((tab) => tab.kind === "sidechat" && !tab.targetId);
  if (temporary && !confirmed && ctx.native.storage.getString(skipSideClose) !== "true") {
    ctx.store.setState({
      sideClose: {
        viewKey: prev.sessionViewKey,
        draft: prev.sideChatDraft,
        token: crypto.randomUUID(),
        tabs,
      },
    });
    return;
  }
  const result = closeWorkspaceTabs(prev.workspaceTabs, prev.activeWorkspaceTabId, ids);
  if (!result.closed.length) return;
  const documents = new Map(prev.documents);
  for (const tabId of ids) documents.delete(tabId);
  ctx.store.setState({
    documents,
    ...(temporary && { sideChatDraft: "" }),
    workspaceTabs: result.tabs,
    ...closedFocus(prev, result),
    closedTabUndoStack: result.closed.reduceRight(pushClosedTabUndo, prev.closedTabUndoStack),
  });
}
