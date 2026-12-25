import { hasPredictionRuntime, predictionTarget, visiblePrediction } from "@solir/stave";
import {
  useCallback,
  useRef,
  useId,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { useDispatch, useSlice, useStaveGraph } from "../primitives/StaveContext";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { Switch } from "./ui/primitives";

function touchKeyboard() {
  return (
    typeof navigator !== "undefined" &&
    (/Android|iPhone|iPad|iPod/u.test(navigator.userAgent) ||
      (navigator.maxTouchPoints > 1 && /Macintosh/u.test(navigator.userAgent)))
  );
}

export function PredictionSetting() {
  const { t } = useI18n();
  const available = useSlice(hasPredictionRuntime);
  const enabled = useSlice((s) => s.showPredictions);
  const dispatch = useDispatch();
  const description = useId();
  const id = useId();
  if (!available) return null;
  let detail = t("settings.predictionsDescription");
  if (touchKeyboard()) detail = t("settings.predictionsMobile");
  return (
    <label htmlFor={id} className="flex items-center justify-between gap-5 px-4 py-3.5">
      <span className="min-w-0">
        <span className="block text-[13px] font-medium">{t("settings.predictions")}</span>
        <span id={description} className="mt-1 block text-xs leading-relaxed text-muted-foreground">
          {detail}
        </span>
      </span>
      <Switch
        id={id}
        checked={enabled}
        aria-label={t("settings.predictions")}
        aria-describedby={description}
        onCheckedChange={(value) => void dispatch({ kind: "ui.showPredictions", enabled: value })}
      />
    </label>
  );
}

type Field = HTMLTextAreaElement | HTMLInputElement;

function observeVisibility(change: () => void) {
  document.addEventListener("visibilitychange", change);
  return () => document.removeEventListener("visibilitychange", change);
}

function mobileAccept(event: InputEvent) {
  if (event.isComposing || !event.cancelable || event.inputType !== "insertText") return false;
  if (event.data !== " " && event.data !== "\u3000") return false;
  const el = event.target;
  return (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && !el.value;
}

function usePredictionRequest(blocked: boolean) {
  const dispatch = useDispatch();
  const { scheduler } = useStaveGraph();
  const target = useSlice(predictionTarget);
  const known = useSlice((s) => s.prediction?.target);
  const visible = useSyncExternalStore(
    observeVisibility,
    () => !document.hidden,
    () => false
  );
  const available = !blocked && visible;
  const hint = useSlice(visiblePrediction);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !available || !target) return;
      if (target !== known) {
        const timer = scheduler.schedule(
          180,
          () => void dispatch({ kind: "composer.prediction", action: "request", target })
        );
        return () => timer.cancel();
      }
      if (!hint) return;
      const expiry = scheduler.schedule(
        Math.max(0, hint.expiresAt - Date.now()),
        () => void dispatch({ kind: "composer.prediction", action: "dismiss", target })
      );
      if (!touchKeyboard()) return () => expiry.cancel();
      const acceptSpace = (event: InputEvent) => {
        if (!mobileAccept(event)) return;
        event.preventDefault();
        void dispatch({ kind: "composer.prediction", action: "accept", target });
      };
      node.addEventListener("beforeinput", acceptSpace);
      return () => {
        expiry.cancel();
        node.removeEventListener("beforeinput", acceptSpace);
      };
    },
    [available, target, known, hint, scheduler, dispatch]
  );
  if (available) return { ref, prediction: hint };
  return { ref };
}

function composingKey(event: KeyboardEvent<Field>) {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

function predictionAction(event: KeyboardEvent<Field>) {
  if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
  if (event.key === "Escape") return "dismiss";
  if (["Tab", "ArrowRight", "Enter"].includes(event.key)) return "accept";
  if (event.key === " " && touchKeyboard()) return "accept";
  return;
}

export function usePromptPrediction(blocked: boolean) {
  const [composing, compose] = useState(false);
  const { ref, prediction } = usePredictionRequest(blocked || composing);
  const acceptedEnter = useRef(false);
  const dispatch = useDispatch();
  const id = useId();
  function handleKey(event: KeyboardEvent<Field>) {
    if (composingKey(event) || composing) return true;
    if (!event.repeat) acceptedEnter.current = false;
    if (acceptedEnter.current && event.key === "Enter") {
      event.preventDefault();
      return true;
    }
    if (!prediction || event.currentTarget.value || event.repeat) return false;
    const action = predictionAction(event);
    if (!action) return false;
    event.preventDefault();
    event.stopPropagation();
    acceptedEnter.current = event.key === "Enter";
    void dispatch({ kind: "composer.prediction", action, target: prediction.target });
    return true;
  }
  return {
    ref,
    placeholder(text: string) {
      if (!prediction) return text;
      return;
    },
    hint: prediction && { id, text: prediction.text },
    handleKey,
    field: {
      "aria-describedby": prediction && id,
      onCompositionStart: () => compose(true),
      onCompositionEnd: () => compose(false),
    },
  };
}

export function PredictionHint({
  hint,
  compact = false,
}: {
  readonly hint: ReturnType<typeof usePromptPrediction>["hint"];
  readonly compact?: boolean;
}) {
  const { t } = useI18n();
  const learned = useSlice((s) => s.acceptedPrediction);
  if (!hint) return null;
  let shortcut = t("prediction.tab");
  if (touchKeyboard()) shortcut = t("prediction.space");
  return (
    <>
      <span
        aria-hidden="true"
        data-prompt-prediction=""
        className={cn(
          "pointer-events-none col-start-1 row-start-1 min-w-0 select-none text-muted-foreground",
          compact && "z-10 self-center truncate px-[11px] text-xs",
          !compact &&
            "line-clamp-4 self-start px-1.5 py-0.5 text-[15px] leading-[1.55] [overflow-wrap:anywhere]"
        )}
      >
        <bdi>{hint.text}</bdi>
        {!learned && !compact && (
          <span className="ms-1.5 inline-block whitespace-nowrap rounded-[7px] bg-foreground/[0.035] px-1.75 py-0.5 align-baseline text-[13px] font-normal leading-4 text-muted-foreground/85">
            {shortcut}
          </span>
        )}
      </span>
      <output id={hint.id} className="sr-only">
        {t("prediction.accessible", { text: hint.text, shortcut })}
      </output>
    </>
  );
}
