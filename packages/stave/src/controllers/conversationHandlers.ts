import type { ParsedIntentRegistry } from "../intents/parseTypes";
import type { ControllerContext } from "./types";
import { chooseResponse } from "./responseChoice";
import { exportTranscript } from "./transcript";
import { openConversation } from "./openConversation";
import { controlNotes } from "./chatNotes";
import { resolvedTargetEnv } from "../state/connectorSelectors";
import { historyAction } from "./historyActions";

import { controlGoal } from "./sessionGoal";
import { sessionProcesses } from "./sessionProcesses";
import { earlierResources } from "./conversationResources";
import { conversationFind } from "./conversationFind";
export type ConversationHandlers = Pick<
  ParsedIntentRegistry,
  | "session.processes"
  | "session.goal"
  | "conversation.resources"
  | "conversation.find"
  | "history.select"
  | "conversation.export"
  | "conversation.open"
  | "session.notes"
  | "composer.ide"
  | "history.action"
>;
export function conversationHandlers(ctx: ControllerContext): ConversationHandlers {
  return {
    "session.processes": (intent) => sessionProcesses(ctx, intent),
    "session.goal": (intent) => controlGoal(ctx, intent),
    "conversation.resources": () => earlierResources(ctx),
    "conversation.find": (intent) => conversationFind(ctx, intent),
    "history.select": (intent) => chooseResponse(ctx, intent),
    "conversation.export": (intent) => exportTranscript(ctx, intent),
    "conversation.open": (intent) => openConversation(ctx, intent),
    "session.notes": (intent) => controlNotes(ctx, intent),
    "composer.ide": ({ enabled }) => {
      const s = ctx.store.getState();
      ctx.store.setState({
        ideEnabled:
          !!s.activeProjectId && resolvedTargetEnv(s) === "local" && (enabled ?? !s.ideEnabled),
      });
    },
    "history.action": (intent) => historyAction(ctx, intent),
  };
}
