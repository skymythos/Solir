import {
  ClefOp,
  CompactSessionRequestSchema,
  TurnEventSchema,
  type PendingUserInputPrompt,
} from "@solir/protocol";
import type { UserInputReplyPayload } from "../clef/client";
import type { ParsedIntentRegistry } from "../intents";
import type { StaveStoreApi } from "../state/store";
import { runWithErrorToast, type ControllerContext } from "./types";

export type PortalHandlers = Pick<
  ParsedIntentRegistry,
  | "portal.respondUserInput"
  | "portal.dismissPlanCta"
  | "composer.setCollaborationMode"
  | "session.compact"
>;

export class UserInputPromptHub {
  private readonly responders = new Map<string, (reply: UserInputReplyPayload) => Promise<void>>();

  register(
    store: StaveStoreApi,
    prompt: PendingUserInputPrompt,
    respond: (reply: UserInputReplyPayload) => Promise<void>
  ): void {
    const key = `${prompt.sessionId}:${prompt.requestId}`;
    this.responders.set(key, respond);
    store.setState((s) => ({
      pendingUserInputBySession: {
        ...s.pendingUserInputBySession,
        [prompt.sessionId]: prompt,
      },
    }));
  }

  async respond(
    store: StaveStoreApi,
    sessionId: string,
    requestId: string,
    reply: UserInputReplyPayload
  ): Promise<void> {
    const key = `${sessionId}:${requestId}`;
    const fn = this.responders.get(key);
    this.responders.delete(key);
    store.setState((s) => {
      const next = { ...s.pendingUserInputBySession };
      if (next[sessionId]?.requestId === requestId) {
        delete next[sessionId];
      }
      return { pendingUserInputBySession: next };
    });
    if (fn) {
      await fn(reply);
    }
  }

  dispose(): void {
    this.responders.clear();
  }
}

export function createPortalHandlers(
  ctx: ControllerContext,
  userInputHub: UserInputPromptHub
): PortalHandlers {
  return {
    "portal.respondUserInput": async (intent) => {
      await runWithErrorToast(ctx, "Failed to submit answer", async () => {
        await userInputHub.respond(ctx.store, intent.sessionId, intent.requestId, {
          dismissed: intent.dismissed,
          answers: intent.answers,
        });
      });
    },
    "portal.dismissPlanCta": (intent) => {
      ctx.store.setState((s) => ({
        dismissedPlanBlockIds: { ...s.dismissedPlanBlockIds, [intent.blockId]: true },
      }));
    },
    "composer.setCollaborationMode": (intent) => {
      ctx.store.setState({ collaborationMode: intent.mode });
    },
    "session.compact": async (intent) => {
      await runWithErrorToast(ctx, "Failed to compact context", async () => {
        await ctx.clef.call({
          op: ClefOp.SESSION_COMPACT,
          reqSchema: CompactSessionRequestSchema,
          reqInit: { sessionId: intent.sessionId },
          resSchema: TurnEventSchema,
        });
        ctx.showToast("Context compacted");
      });
    },
  };
}
