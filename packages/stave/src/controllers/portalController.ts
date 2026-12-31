import { ClefOp, CompactSessionRequestSchema, TurnEventSchema } from "@solir/protocol";
import { supportsAgentFeature } from "../state/conversationSelectors";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import type { StaveStoreApi } from "../state/types";
import { runWithErrorToast, showErrorToast, type ControllerContext } from "./types";

const compactionStarted = "compaction_started";

type PortalHandlers = Pick<
  ParsedIntentRegistry,
  | "portal.respondUserInput"
  | "portal.dismissPlanCta"
  | "composer.setCollaborationMode"
  | "session.compact"
>;

interface InputResponder {
  respond(
    store: StaveStoreApi,
    intent: ParsedIntentByKind<"portal.respondUserInput">
  ): Promise<void>;
}

function accepted(
  reply: { sessionId: string; toolId: string; status: string },
  id: string,
  cli: string
) {
  return reply.sessionId === id && reply.toolId === cli && reply.status === compactionStarted;
}

export function createPortalHandlers(
  ctx: ControllerContext,
  userInputHub: InputResponder
): PortalHandlers {
  const pending = new Set<string>();
  return {
    "portal.respondUserInput": async (intent) => {
      await runWithErrorToast(ctx, "Failed to submit answer", async () => {
        await userInputHub.respond(ctx.store, intent);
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
      const { sessionId } = intent;
      const state = ctx.store.getState();
      if (sessionId !== state.activeSessionId || pending.has(sessionId)) return;
      const session = state.sessions.find((row) => row.id === sessionId);
      if (!session || !supportsAgentFeature(state, "compact")) {
        ctx.showToast(ctx.i18n.t("web:agent.unavailable"));
        return;
      }
      const current = () => {
        const next = ctx.store.getState();
        return (
          next.activeSessionId === sessionId &&
          next.sessionViewKey === state.sessionViewKey &&
          next.selectedCli === state.selectedCli &&
          next.sessions.find((row) => row.id === sessionId)?.revision === session.revision
        );
      };
      pending.add(sessionId);
      try {
        const reply = await ctx.clef.call({
          op: ClefOp.SESSION_COMPACT,
          reqSchema: CompactSessionRequestSchema,
          reqInit: { sessionId, expectedToolId: session.cli, expectedRevision: session.revision },
          resSchema: TurnEventSchema,
        });
        if (!current()) return;
        if (!accepted(reply, sessionId, session.cli)) {
          ctx.showToast(ctx.i18n.t("web:agent.compactFailed"));
          return;
        }
        ctx.showToast(ctx.i18n.t("web:agent.compactStarted"));
      } catch (err) {
        if (current()) showErrorToast(ctx, err, ctx.i18n.t("web:agent.compactFailed"));
      } finally {
        pending.delete(sessionId);
      }
    },
  };
}
