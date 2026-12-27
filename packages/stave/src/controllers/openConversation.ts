import type { ParsedIntentByKind } from "../intents/parseTypes";
import { parseThreadLink } from "../types/threadLink";
import { revealConversation } from "./workspaceTabsController";
import { selectSession } from "./sessionThreadHelpers";
import { conversationFind } from "./conversationFind";
import type { ControllerContext } from "./types";

export async function openConversation(
  ctx: ControllerContext,
  command: ParsedIntentByKind<"conversation.open">
) {
  const link = parseThreadLink(command.href);
  const session = ctx.store.getState().sessions.find((s) => s.id === link?.sessionId);
  if (
    !link ||
    !session ||
    session.archived ||
    session.sshHostId ||
    session.executionEnv === "remote"
  )
    return ctx.showToast(ctx.i18n.t("web:transcript.missing"));
  const sessionId = session.id;
  if (command.window) return newWindow(ctx, session);
  const selected = selectSession(ctx, { kind: "session.select", sessionId });
  if (!session.sideChat) revealConversation(ctx);
  await selected;
  if (!link.blockId || !showing(ctx, session)) return;
  conversationFind(ctx, {
    kind: "conversation.find",
    action: "jump",
    sessionId,
    blockId: link.blockId,
  });
}
function showing(ctx: ControllerContext, session: import("@solir/protocol").SessionSummary) {
  const state = ctx.store.getState();
  if (!session.sideChat) return state.activeSessionId === session.id;
  if (state.activeSessionId !== session.parentSessionId) return false;
  const tab = state.workspaceTabs.find((t) => t.id === state.activeWorkspaceTabId);
  return tab?.kind === "sidechat" && tab.targetId === session.id;
}

async function newWindow(
  ctx: ControllerContext,
  session: import("@solir/protocol").SessionSummary
) {
  const sessionId = session.id;

  try {
    if (
      !session.sideChat &&
      (await ctx.native.desktop.detachTab?.({
        kind: "conversation",
        tabId: "thread-" + sessionId,
        sessionId,
        title: session.title,
        projectId: session.projectId,
      }))
    )
      return;
  } catch {
    return ctx.showToast(ctx.i18n.t("web:transcript.windowError"));
  }
  return ctx.showToast(ctx.i18n.t("web:transcript.windowError"));
}
