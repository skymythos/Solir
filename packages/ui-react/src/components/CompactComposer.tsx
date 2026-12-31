import { dispatchChatPrompt } from "../lib/composerDraftHelpers";
import { localProjectMain } from "@solir/stave";
import { ModeSelect } from "./ThreadControls";
import { useBatchConsent } from "./ui/useProjectRefresh";
import { CoordinationBudget } from "./ui/CoordinationBudget";
import { usePromptPrediction, PredictionHint } from "./PromptPrediction";
import { StopButton } from "./ComposerDockChrome";
import type { FormEvent, KeyboardEvent, ReactNode } from "react";
import { ArrowUp } from "lucide-react";
import { useI18n } from "../i18n";
import { useComposerSelection, useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Input } from "./ui/primitives";

export function CompactComposer({ children }: { readonly children: ReactNode }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const selection = useComposerSelection();
  const sending = useSlice((s) => s.composerSending || Boolean(s.composerReview));
  const isStreaming = useSlice((s) => s.isStreaming);
  const viewKey = useSlice((s) => s.sessionViewKey);
  const draft = useSlice((s) => s.composerDraft);
  const main = useSlice(localProjectMain);
  const { blocked, coordinationRevision, batchScript } = useBatchConsent();
  const prediction = usePromptPrediction(false);
  const setDraft = (text: string) => void dispatch({ kind: "composer.edit", viewKey, text });

  const sendPrompt = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming || sending || blocked) return;
    dispatchChatPrompt(dispatch, selection, trimmed, {
      coordinationRevision,
      verifyScriptSha256: batchScript?.contentSha256,
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    sendPrompt();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (prediction.handleKey(event)) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendPrompt();
    }
  };

  return (
    <div
      data-testid="solir-full-compact-composer"
      data-collapsed="false"
      className="shrink-0 border-t border-border bg-card/95 px-3 py-2"
    >
      {main && <CoordinationBudget batchScript={batchScript} />}
      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        {children}
        <ModeSelect />
        <div ref={prediction.ref} className="grid min-w-0 flex-1">
          <PredictionHint compact hint={prediction.hint} />
          <Input
            {...prediction.field}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label={t("fullComposer.placeholder")}
            placeholder={prediction.placeholder(t("fullComposer.placeholder"))}
            className="col-start-1 row-start-1 h-8 min-w-0 text-xs"
          />
        </div>
        {isStreaming && <StopButton />}
        {!isStreaming && (
          <Button
            type="submit"
            size="icon-sm"
            disabled={!draft.trim() || sending || blocked}
            aria-label={t("fullComposer.sendAria")}
          >
            <ArrowUp className="size-3.5" />
          </Button>
        )}
      </form>
    </div>
  );
}
