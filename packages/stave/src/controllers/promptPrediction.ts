import {
  ClefOp,
  SessionPredictionRequestSchema,
  SessionPredictionResponseSchema,
} from "@solir/protocol";
import type { ParsedIntentByKind } from "../intents/parseTypes";
import { predictionSource, predictionTarget } from "../state/promptPrediction";
import type { Prediction } from "../state/viewTypes";
import { editDraft, updateSessionView } from "../state/sessionView";
import type { ControllerContext } from "./types";

const maximumCodeUnits = 480;
const maximumCharacters = 240;

type Pending = Extract<Prediction, { status: "waiting" }>;
type Target = NonNullable<ReturnType<typeof predictionSource>>;

export function plainSuggestion(input: string) {
  const text = input.trim();
  if (!text || text.length > maximumCodeUnits || [...text].length > maximumCharacters) return "";
  if (/^[/!$#]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|```/u.test(text)) return "";
  return text;
}

function dismissed({ target, runId }: Target): Prediction {
  return { status: "dismissed", target, runId };
}

async function nativeSuggestion(
  ctx: ControllerContext,
  pending: Pending,
  cancel = false
): Promise<Prediction> {
  const { target } = pending;
  try {
    const result = await ctx.clef.call({
      op: ClefOp.SESSION_PREDICTION,
      reqSchema: SessionPredictionRequestSchema,
      reqInit: {
        sessionId: pending.sessionId,
        runId: pending.runId,
        expectedEpoch: BigInt(pending.epoch),
        cancel,
      },
      resSchema: SessionPredictionResponseSchema,
    });
    const text = plainSuggestion(result.text);
    const expiresAt = Number(result.expiresAtUnixMs);
    if (
      result.runId === pending.runId &&
      text &&
      Number.isSafeInteger(expiresAt) &&
      expiresAt > Date.now()
    ) {
      return { status: "ready", target, text, expiresAt };
    }
  } catch {
    return dismissed(pending);
  }
  return dismissed(pending);
}

async function requestPrediction(ctx: ControllerContext, source: Target) {
  const state = ctx.store.getState();
  const { target } = source;
  if (state.prediction?.target === target) return;
  const pending: Pending = { status: "waiting", ...source };
  ctx.store.setState({ prediction: pending });
  const prediction = await nativeSuggestion(ctx, pending);
  const current = ctx.store.getState();
  const matches = predictionTarget(current) === target;
  updateSessionView(ctx.store, state.sessionViewKey, (view) => {
    if (view.prediction !== pending) return;
    if (!matches) return { prediction: undefined };
    return { prediction };
  });
}

export function handlePrediction(
  ctx: ControllerContext,
  intent: ParsedIntentByKind<"composer.prediction">
) {
  const state = ctx.store.getState();
  const selected = predictionSource(state);
  if (!selected || selected.target !== intent.target) return;
  if (intent.action === "request") return requestPrediction(ctx, selected);
  const hint = state.prediction;
  if (!hint || hint.target !== intent.target) return;
  const prediction = dismissed(selected);
  if (intent.action === "dismiss") {
    ctx.store.setState({ prediction });
    if (hint.status === "waiting") void nativeSuggestion(ctx, hint, true);
    return;
  }
  if (intent.action === "accept") acceptPrediction(ctx, hint, prediction);
}

function acceptPrediction(ctx: ControllerContext, hint: Prediction, prediction: Prediction) {
  if (hint.status !== "ready" || hint.expiresAt <= Date.now()) return;
  const state = ctx.store.getState();
  ctx.store.setState({ prediction, acceptedPrediction: true, ...editDraft(state, hint.text) });
  if (!state.acceptedPrediction) ctx.native.storage.setString("accepted-prediction", "true");
}

function releasePrediction(hint: Prediction | undefined, pending: Pending[]) {
  if (hint?.status === "dismissed") return hint;
  if (hint?.status === "waiting") pending.push(hint);
  return;
}

export function setPredictionPreference(ctx: ControllerContext, enabled: boolean) {
  const state = ctx.store.getState();
  if (state.showPredictions === enabled) return;
  const backgroundViews = new Map(state.backgroundViews);
  const pending: Pending[] = [];
  const prediction = releasePrediction(state.prediction, pending);
  for (const [id, view] of backgroundViews) {
    const next = releasePrediction(view.prediction, pending);
    if (next !== view.prediction) backgroundViews.set(id, { ...view, prediction: next });
  }
  ctx.store.setState({ showPredictions: enabled, prediction, backgroundViews });
  for (const item of pending) void nativeSuggestion(ctx, item, true);
  ctx.native.storage.setString("show-predictions", String(enabled));
}
