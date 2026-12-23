import { sideChatStore } from "../state/sideChatView";
import { createChatHandlers } from "../controllers/chatController";
import { createComposerHandlers } from "../controllers/composerController";
import { createDelightHandlers } from "../controllers/delightController";
import { createOrchestrationHandlers } from "../controllers/orchestrationController";
import { createPortalHandlers, UserInputPromptHub } from "../controllers/portalController";
import type { ControllerContext } from "../controllers/types";
import { createUIHandlers } from "../controllers/uiController";
import { createWorkspaceCatalogHandlers } from "../controllers/workspaceCatalogController";
import { createIntentDispatcher, type ParsedIntentRegistry } from "../intents";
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
    ...chat,
    ...createComposerHandlers(ctx),
    ...createPortalHandlers(ctx, hub),
    ...delight,
    "session.steer": followUps["session.steer"],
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
  const child = state.sessions.find(
    (s) => s.id === id && s.sideChat && !s.archived && s.parentSessionId === state.activeSessionId
  );
  if (!child) return;
  const view = sideChatStore(ctx.store, child, ctx.viewStorage);
  const scoped = conversationRegistry({ ...ctx, store: view }, hub, registry);
  return { getState: view.getState, dispatcher: createIntentDispatcher(scoped, ctx.showToast) };
}
