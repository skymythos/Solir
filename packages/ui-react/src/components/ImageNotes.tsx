import { attachmentLimits, type ImageMark } from "@solir/stave";
import { Trash2, Undo2 } from "lucide-react";
import { useI18n } from "../i18n";
import { Button } from "./ui/button";
type Props = {
  readonly marks: readonly ImageMark[];
  readonly selected: number;
  readonly select: (index: number) => void;
  readonly update: (marks: readonly ImageMark[]) => void;
};
export function ImageNotes({ marks, selected, select, update }: Props) {
  const { t } = useI18n();
  function remove(index: number) {
    update(marks.filter((_, i) => i !== index));
    select(Math.min(marks.length - 2, index));
  }
  return (
    <aside className="solir-thin-scroll max-h-[27vh] min-h-0 w-full shrink-0 overflow-auto border-t border-border p-4 text-xs sm:max-h-none sm:w-64 sm:border-t-0 sm:border-l">
      <div className="flex items-center gap-1 font-medium">
        {t("media.notes")}
        <Button
          type="button"
          className="ml-auto"
          size="icon-sm"
          variant="ghost"
          aria-label={t("media.undo")}
          disabled={!marks.length}
          onClick={() => remove(marks.length - 1)}
        >
          <Undo2 />
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!marks.length}
          onClick={() => {
            update([]);
            select(-1);
          }}
        >
          {t("media.clear")}
        </Button>
      </div>
      <p className="mb-3 leading-5 text-muted-foreground">{t("media.hint")}</p>
      {marks.map((mark, index) => (
        <div
          key={index}
          data-selected={index === selected}
          className="mb-2 rounded-xl border border-border p-2 focus-within:ring-1 focus-within:ring-ring data-[selected=true]:border-blue-500"
        >
          <div className="flex items-center gap-2">
            <span className="grid size-5 place-items-center rounded-full bg-blue-600 text-white">
              {index + 1}
            </span>
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="ml-auto"
              aria-label={t("media.remove", { index: index + 1 })}
              onClick={() => remove(index)}
            >
              <Trash2 />
            </Button>
          </div>
          <textarea
            aria-label={t("media.note", { index: index + 1 })}
            ref={(index === selected && focusNote) || undefined}
            onFocus={() => select(index)}
            className="mt-1 w-full resize-none bg-transparent p-1 leading-5 outline-none"
            rows={2}
            maxLength={attachmentLimits.markChars}
            placeholder={t("media.instructions")}
            value={mark.text}
            onChange={(e) =>
              update(
                marks.map((m, i) => {
                  if (i !== index) return m;
                  return { ...m, text: e.target.value };
                })
              )
            }
          />
        </div>
      ))}
    </aside>
  );
}

function focusNote(el: HTMLTextAreaElement | null) {
  if (el && el.ownerDocument.activeElement !== el) el.focus();
}
