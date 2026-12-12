import { useState, type KeyboardEvent } from "react";
import { Mic, Plus, Sparkles, X } from "lucide-react";
import type { DictationDictionaryEntry } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Input, Separator, Textarea } from "./ui/primitives";

function triggerButtonClass(active: boolean): string {
  if (active) {
    return "bg-primary/12 text-primary hover:bg-primary/18";
  }
  return "text-muted-foreground/80 hover:bg-foreground/[0.06] hover:text-foreground";
}

function DictationDictionarySection({
  dictionary,
}: {
  readonly dictionary: readonly DictationDictionaryEntry[];
}) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const [spoken, setSpoken] = useState("");
  const [replacement, setReplacement] = useState("");

  const handleRemove = (spokenKey: string) => {
    const target = spokenKey.toLowerCase();
    const nextEntries = dictionary.filter((item) => item.spoken.toLowerCase() !== target);
    void dispatch({ kind: "dictation.setDictionary", entries: nextEntries });
  };

  const handleAddTerm = () => {
    const cleanSpoken = spoken.trim();
    const cleanReplacement = replacement.trim();
    if (!cleanSpoken || !cleanReplacement) return;
    const key = cleanSpoken.toLowerCase();
    const nextEntries: DictationDictionaryEntry[] = [
      ...dictionary.filter((item) => item.spoken.toLowerCase() !== key),
      { spoken: cleanSpoken, replacement: cleanReplacement },
    ];
    void dispatch({ kind: "dictation.setDictionary", entries: nextEntries });
    setSpoken("");
    setReplacement("");
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    handleAddTerm();
  };

  return (
    <div className="space-y-2">
      <span className="block text-xs font-medium text-muted-foreground">
        {t("dictation.dictionaryTitle")}
      </span>
      {dictionary.length > 0 && (
        <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
          {dictionary.map((entry) => (
            <span
              key={entry.spoken.toLowerCase()}
              className="inline-flex items-center gap-1 rounded-md bg-foreground/[0.05] px-2 py-0.5 font-mono text-[11px] text-foreground"
            >
              <span>{entry.spoken}</span>
              <span aria-hidden="true" className="text-muted-foreground">
                →
              </span>
              <span className="font-medium text-primary">{entry.replacement}</span>
              <button
                type="button"
                aria-label={`${t("common.close")} ${entry.spoken}`}
                onClick={() => handleRemove(entry.spoken)}
                className="cursor-pointer rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="size-2.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        <Input
          value={spoken}
          onChange={(e) => setSpoken(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={t("dictation.spokenPlaceholder")}
          aria-label={t("dictation.spokenPlaceholder")}
          className="h-7 text-xs"
        />
        <Input
          value={replacement}
          onChange={(e) => setReplacement(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={t("dictation.replacementPlaceholder")}
          aria-label={t("dictation.replacementPlaceholder")}
          className="h-7 text-xs"
        />
      </div>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={!spoken.trim() || !replacement.trim()}
        className="h-7 w-full gap-1 text-xs"
        onClick={handleAddTerm}
      >
        <Plus className="size-3" />
        <span>{t("dictation.addTerm")}</span>
      </Button>
    </div>
  );
}

export function ComposerDictationPopover() {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const dictationDictionary = useSlice((s) => s.dictationDictionary);
  const dictationActive = useSlice((s) => s.dictationActive);
  const [transcript, setTranscript] = useState("");

  const handleApply = () => {
    const clean = transcript.trim();
    if (!clean) return;
    void dispatch({ kind: "dictation.applyTranscript", transcript: clean });
    setTranscript("");
  };

  return (
    <Popover onOpenChange={(open) => void dispatch({ kind: "dictation.setActive", active: open })}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("dictation.buttonLabel")}
          title={t("dictation.buttonLabel")}
          data-testid="solir-dictation-trigger"
          className={cn(
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-lg transition-colors",
            triggerButtonClass(dictationActive)
          )}
        >
          <Mic className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-3 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="text-[13px] font-semibold text-foreground">{t("dictation.title")}</span>
          <span
            data-testid="solir-dictation-offline-badge"
            className="text-[11px] text-muted-foreground"
          >
            {t("dictation.offlineBadge")}
          </span>
        </div>
        <div className="space-y-2">
          <Textarea
            rows={2}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder={t("dictation.inputPlaceholder")}
            aria-label={t("dictation.inputPlaceholder")}
            className="min-h-[56px] rounded-xl border border-border/75 bg-background/70 px-2.5 py-2 text-xs"
          />
          <Button
            type="button"
            size="sm"
            disabled={!transcript.trim()}
            className="h-7 w-full gap-1 text-xs"
            onClick={handleApply}
          >
            <Sparkles className="size-3" />
            <span>{t("dictation.applyAction")}</span>
          </Button>
        </div>
        <Separator />
        <DictationDictionarySection dictionary={dictationDictionary} />
      </PopoverContent>
    </Popover>
  );
}
