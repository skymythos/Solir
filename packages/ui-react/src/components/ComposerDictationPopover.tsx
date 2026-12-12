import { useState, type KeyboardEvent } from "react";
import { Mic, Plus, Sparkles, X } from "lucide-react";
import type { DictationDictionaryEntry } from "@solir/protocol";
import { useI18n } from "../i18n";
import { cn } from "../lib/utils";
import { useDispatch, useSlice } from "../primitives/StaveContext";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { Input, Separator, Textarea } from "./ui/primitives";

function triggerButtonClass(active: boolean): string {
  if (active) {
    return "bg-primary/15 text-primary hover:bg-primary/20";
  }
  return "text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground";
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
      <span className="block text-[11px] font-medium text-muted-foreground">
        {t("dictation.dictionaryTitle")}
      </span>
      <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto">
        {dictionary.map((entry) => (
          <span
            key={entry.spoken.toLowerCase()}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/75 px-2 py-0.5 font-mono text-[10.5px] text-foreground"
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
              className="cursor-pointer rounded-full p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-2.5" />
            </button>
          </span>
        ))}
      </div>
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
            "inline-flex size-7 cursor-pointer items-center justify-center rounded-full transition-colors",
            triggerButtonClass(dictationActive)
          )}
        >
          <Mic className="size-3.5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2.5 p-3">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Mic className="size-3.5 text-primary" />
            <span>{t("dictation.title")}</span>
          </div>
          <Badge variant="ok" data-testid="solir-dictation-offline-badge">
            {t("dictation.offlineBadge")}
          </Badge>
        </div>
        <div className="space-y-1.5">
          <Textarea
            rows={2}
            value={transcript}
            onChange={(e) => setTranscript(e.target.value)}
            placeholder={t("dictation.inputPlaceholder")}
            aria-label={t("dictation.inputPlaceholder")}
            className="min-h-[56px] rounded-lg border border-border bg-card/85 px-2.5 py-1.5 text-xs"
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
