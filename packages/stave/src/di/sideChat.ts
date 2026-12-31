import { projectChild, visibleProjectThreadId } from "../types/threadPanel";
import { projectThreadHandlers } from "./projectThreadActions";
import { sideChatStore } from "../state/sideChatView";
import { createChatHandlers } from "../controllers/chatController";
import { createComposerHandlers } from "../controllers/composerController";
import { createDelightHandlers } from "../controllers/delightController";
import { createOrchestrationHandlers } from "../controllers/orchestrationController";
import { createPortalHandlers } from "../controllers/portalController";
import type { UserInputPromptHub } from "./userInputHub";
import type { ControllerContext } from "../controllers/types";
import { createUIHandlers } from "../controllers/uiController";
import { createWorkspaceCatalogHandlers } from "../controllers/workspaceCatalogController";
import { createIntentDispatcher, type AppIntent, type ParsedIntentRegistry } from "../intents";

function startsNestedConversation(intent: AppIntent) {
  if (intent.kind === "history.action") return intent.action === "fork";
  if (intent.kind === "ui.setWorkbenchTab" || intent.kind === "ui.toggleWorkbench")
    return intent.tab === "sidechat";
  if (intent.kind === "workspaceTab.upsert") return intent.tab.kind === "sidechat";
  return (
    intent.kind === "session.forkAtTurn" ||
    intent.kind === "sidechat.open" ||
    intent.kind === "sidechat.send" ||
    intent.kind === "ui.toggleSideChat"
  );
}

function conversationRegistry(
  ctx: ControllerContext,
  hub: UserInputPromptHub,
  registry: ParsedIntentRegistry
) {
  const ui = createUIHandlers(ctx, () => {});
  const catalog = createWorkspaceCatalogHandlers(ctx);
  const chat = createChatHandlers(ctx);
  const delight = createDelightHandlers(ctx, chat);
  const followUps = createOrchestrationHandlers(ctx, chat);
  return {
    ...registry,
    ...projectThreadHandlers(ctx),
    ...chat,
    ...createComposerHandlers(ctx),
    ...createPortalHandlers(ctx, hub),
    ...delight,
    "session.steer": followUps["session.steer"],
    "session.queueList": followUps["session.queueList"],
    "session.queueRecover": followUps["session.queueRecover"],
    "session.queueUpsert": followUps["session.queueUpsert"],
    "composer.seedDraft": catalog["composer.seedDraft"],
    "nav.setCli": ui["nav.setCli"],
    "nav.setModel": ui["nav.setModel"],
    "nav.setEffort": ui["nav.setEffort"],
  };
}

export function sideChatBinding(
  id: string,
  ctx: ControllerContext,
  hub: UserInputPromptHub,
  registry: ParsedIntentRegistry
) {
  const state = ctx.store.getState();
  const side = state.sessions.find(
    (s) => s.id === id && s.sideChat && !s.archived && s.parentSessionId === state.activeSessionId
  );
  const child = side ?? projectChild(state, id);
  if (!child) return;
  const view = sideChatStore(ctx.store, child, ctx.viewStorage);
  const scoped = conversationRegistry({ ...ctx, store: view }, hub, registry);
  const dispatcher = createIntentDispatcher(scoped, ctx.showToast);
  if (side) return { getState: view.getState, dispatcher };
  const parentKey = state.sessionViewKey;
  const dispatch: typeof dispatcher.dispatch = async (intent) => {
    const current = ctx.store.getState();
    if (current.sessionViewKey !== parentKey || visibleProjectThreadId(current) !== id) return;
    if ("sessionId" in intent && intent.sessionId && intent.sessionId !== id) return;
    if (startsNestedConversation(intent)) return;
    await dispatcher.dispatch(intent);
  };
  return { getState: view.getState, dispatcher: { dispatch } };
}
