import { useState, type KeyboardEvent } from "react";
import { Plus, X } from "lucide-react";
import type { DictationDictionaryEntry } from "@solir/protocol";
import { useI18n } from "../i18n";
import { useDispatch } from "../primitives/StaveContext";
import { Button } from "./ui/button";
import { Input } from "./ui/primitives";

export function DictationDictionarySection({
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
