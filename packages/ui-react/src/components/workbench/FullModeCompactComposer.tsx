import { useState, type FormEvent, type KeyboardEvent } from "react";
import { ArrowUp, ChevronDown, ChevronUp, Square } from "lucide-react";
import { useI18n } from "../../i18n";
import { useDispatch, useSlice } from "../../primitives/StaveContext";
import { Button } from "../ui/button";
import { Input } from "../ui/primitives";

function CollapsedCompactComposer({ selectedCli }: { selectedCli: string }) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  return (
    <div
      data-testid="solir-full-compact-composer"
      data-collapsed="true"
      className="flex shrink-0 items-center justify-between border-t border-border bg-card/90 px-3 py-1.5"
    >
      <button
        type="button"
        aria-label={t("fullComposer.expandAria")}
        onClick={() =>
          void dispatch({ kind: "workspace.setFullComposerCollapsed", collapsed: false })
        }
        className="flex flex-1 cursor-pointer items-center gap-2 text-left text-xs text-muted-foreground hover:text-foreground"
      >
        <ChevronUp className="size-3.5" />
        <span>{t("fullComposer.collapsedLabel")}</span>
      </button>
      <span className="font-mono text-[10px] text-muted-foreground">{selectedCli}</span>
    </div>
  );
}

export function FullModeCompactComposer() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const collapsed = useSlice((s) => s.fullComposerCollapsed);
  const activeSessionId = useSlice((s) => s.activeSessionId);
  const selectedCli = useSlice((s) => s.selectedCli);
  const selectedModel = useSlice((s) => s.selectedModel);
  const selectedEffort = useSlice((s) => s.selectedEffort);
  const isStreaming = useSlice((s) => s.isStreaming);
  const [draft, setDraft] = useState("");

  if (collapsed) {
    return <CollapsedCompactComposer selectedCli={selectedCli} />;
  }

  const sendPrompt = () => {
    const trimmed = draft.trim();
    if (!trimmed || isStreaming) return;
    setDraft("");
    void dispatch({
      kind: "chat.send",
      sessionId: activeSessionId,
      prompt: trimmed,
      cli: selectedCli,
      model: selectedModel,
      effort: selectedEffort,
      idempotencyKey: `full-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    sendPrompt();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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
      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("fullComposer.collapseAria")}
          onClick={() =>
            void dispatch({ kind: "workspace.setFullComposerCollapsed", collapsed: true })
          }
        >
          <ChevronDown className="size-3.5" />
        </Button>
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          aria-label={t("fullComposer.placeholder")}
          placeholder={t("fullComposer.placeholder")}
          className="h-8 flex-1 text-xs"
        />
        {isStreaming && (
          <Button
            type="button"
            size="icon-sm"
            variant="destructive"
            aria-label={t("composer.stop")}
            onClick={() => void dispatch({ kind: "chat.stop" })}
          >
            <Square className="size-3" />
          </Button>
        )}
        {!isStreaming && (
          <Button
            type="submit"
            size="icon-sm"
            disabled={!draft.trim()}
            aria-label={t("fullComposer.sendAria")}
          >
            <ArrowUp className="size-3.5" />
          </Button>
        )}
      </form>
    </div>
  );
}
