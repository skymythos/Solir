import { ClefOp, SessionA2uiActionRequestSchema, SendPromptResponseSchema } from "@solir/protocol";
import type { ParsedIntentByKind, ParsedIntentRegistry } from "../intents/parseTypes";
import { updateSessionStreaming } from "./syncController";
import { showErrorToast, type ControllerContext } from "./types";

type A2uiHandlers = Pick<ParsedIntentRegistry, "a2ui.setDataValue" | "a2ui.submitAction">;

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function resolveActionIdempotencyKey(
  provided: string | undefined,
  blockId: string,
  actionName: string
): string {
  if (provided) return provided;
  return `a2ui-${blockId}-${actionName}-${Date.now()}`;
}

async function handleA2uiSubmitAction(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"a2ui.submitAction">
): Promise<void> {
  const snap = ctx.a2uiHub.getSnapshot(intent.blockId);
  if (snap?.submitting) return;
  const idempotencyKey = resolveActionIdempotencyKey(
    intent.idempotencyKey,
    intent.blockId,
    intent.actionName
  );
  const prev = ctx.store.getState();
  if (prev.processedIdempotencyKeys[idempotencyKey]) return;

  ctx.a2uiHub.setSubmitting(intent.blockId, true, { error: null });
  ctx.store.setState({
    ...updateSessionStreaming(prev, intent.sessionId, true),
    processedIdempotencyKeys: { ...prev.processedIdempotencyKeys, [idempotencyKey]: true },
  });

  try {
    const res = await ctx.clef.call({
      op: ClefOp.SESSION_A2UI_ACTION,
      reqSchema: SessionA2uiActionRequestSchema,
      reqInit: {
        sessionId: intent.sessionId,
        blockId: intent.blockId,
        surfaceId: intent.surfaceId,
        sourceComponentId: intent.sourceComponentId,
        actionName: intent.actionName,
        contextJson: JSON.stringify(intent.context),
      },
      resSchema: SendPromptResponseSchema,
      idempotencyKey,
    });
    ctx.a2uiHub.setSubmitting(intent.blockId, false, {
      submittedAction: intent.actionName,
      error: null,
    });
    const latest = ctx.store.getState();
    ctx.store.setState({
      lastSeqBySession: {
        ...latest.lastSeqBySession,
        [intent.sessionId]: Math.max(
          latest.lastSeqBySession[intent.sessionId] ?? 0,
          Number(res.userEventSeq)
        ),
      },
    });
  } catch (err) {
    ctx.a2uiHub.setSubmitting(intent.blockId, false, {
      error: formatErrorMessage(err),
    });
    const latest = ctx.store.getState();
    const processedIdempotencyKeys = { ...latest.processedIdempotencyKeys };
    delete processedIdempotencyKeys[idempotencyKey];
    ctx.store.setState({
      ...updateSessionStreaming(latest, intent.sessionId, false),
      processedIdempotencyKeys,
    });
    showErrorToast(ctx, err, "Failed to submit A2UI action");
  }
}

export function createA2uiHandlers(ctx: ControllerContext): A2uiHandlers {
  return {
    "a2ui.setDataValue": (intent) => {
      ctx.a2uiHub.setLocalDataValue(intent.blockId, intent.path, intent.value);
    },
    "a2ui.submitAction": (intent) => handleA2uiSubmitAction(ctx, intent),
  };
}
