import { useState, type KeyboardEvent } from "react";
import {
  Bold,
  Code,
  Eye,
  EyeOff,
  Italic,
  Link2,
  List,
  ListOrdered,
  RemoveFormatting,
  X,
} from "lucide-react";
import {
  draftLink,
  formatLines,
  formatLabels,
  formatMark,
  linkAt,
  styles,
  type DraftRange,
  type TextMark,
} from "../lib/draftFormatting";
import { useI18n } from "../i18n";

const visibleStyleCount = 4;

export function draftSelection(input: HTMLTextAreaElement): DraftRange {
  return { text: input.value, start: input.selectionStart, end: input.selectionEnd };
}
export function markdownShortcut(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.nativeEvent.isComposing) return;
  const actions: Record<string, TextMark | "link"> = {
    b: "bold",
    i: "italic",
    k: "link",
    e: "code",
  };
  return actions[e.key.toLowerCase()];
}

const commands = { bold: Bold, italic: Italic, code: Code };
const toolClass =
  "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";
export function DraftFormatting({
  selection,
  commit,
  preview,
  setPreview,
  link,
  editLink,
  close,
  focus,
}: {
  readonly selection: () => DraftRange | undefined;
  readonly commit: (change: DraftRange) => void;
  readonly preview: boolean;
  readonly setPreview: (open: boolean) => void;
  readonly link?: DraftRange;
  readonly editLink: (range?: DraftRange) => void;
  readonly focus: () => void;
  readonly close: () => void;
}) {
  const { t } = useI18n();
  const Preview = (preview && EyeOff) || Eye;
  const select = selection;
  function mark(key: TextMark) {
    const range = select();
    if (range) commit(formatMark(range, key));
  }
  if (link)
    return (
      <LinkEditor
        link={link}
        commit={commit}
        cancel={() => {
          editLink();
          focus();
        }}
      />
    );
  const previewTitle = (preview && t("format.edit")) || t("format.preview");
  return (
    <div
      role="toolbar"
      tabIndex={-1}
      aria-label={t("format.toolbar")}
      className="flex flex-wrap items-center gap-0.5 px-0.5 text-xs"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <TextStyles selection={selection} commit={commit} />
      {(Object.keys(commands) as TextMark[]).map((key) => {
        const Icon = commands[key];
        const title = t(formatLabels[key]);
        return (
          <button
            className={toolClass}
            type="button"
            key={key}
            title={title}
            aria-label={title}
            onClick={() => mark(key)}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}
      <button
        type="button"
        className={toolClass}
        title={t("format.link")}
        aria-label={t("format.link")}
        onClick={() => editLink(select() ?? undefined)}
      >
        <Link2 className="size-3.5" />
      </button>
      <button
        type="button"
        className={toolClass + " ml-auto"}
        aria-label={previewTitle}
        title={previewTitle}
        aria-pressed={preview}
        onClick={() => setPreview(!preview)}
      >
        <Preview className="size-3.5" />
      </button>
      <button type="button" className={toolClass} aria-label={t("format.cancel")} onClick={close}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}
function focusInput(el: HTMLInputElement | null) {
  el?.focus();
}
function LinkEditor({
  link,
  commit,
  cancel,
}: {
  readonly link: DraftRange;
  readonly commit: (r: DraftRange) => void;
  readonly cancel: () => void;
}) {
  const { t } = useI18n();
  const existing = linkAt(link);
  const [url, setUrl] = useState(existing?.url ?? "");
  const [invalid, setInvalid] = useState(false);
  const apply = (value: string | null) => {
    const next = draftLink(link, value);
    if (next) return commit(next);
    setInvalid(true);
  };
  return (
    <div className="text-xs">
      <div className="flex items-center gap-1 rounded-lg border bg-background px-2">
        <Link2 className="size-3.5 text-muted-foreground" />
        <input
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (!["Enter", "Escape"].includes(e.key)) return;
            e.preventDefault();
            if (e.key === "Escape") return cancel();
            apply(url);
          }}
          ref={focusInput}
          className="h-8 min-w-0 flex-1 bg-transparent px-1 outline-none"
          aria-label={t("format.url")}
          placeholder={t("format.url")}
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setInvalid(false);
          }}
        />
        {existing && (
          <button
            type="button"
            className={toolClass}
            aria-label={t("format.remove")}
            onClick={() => apply(null)}
          >
            <RemoveFormatting className="size-3.5" />
          </button>
        )}
        <button
          type="button"
          className="rounded-md bg-primary px-2 py-1 text-primary-foreground"
          onClick={() => apply(url)}
        >
          {t("format.apply")}
        </button>
        <button
          type="button"
          className={toolClass}
          aria-label={t("format.cancel")}
          onClick={cancel}
        >
          <X className="size-3.5" />
        </button>
      </div>
      {invalid && (
        <p role="alert" className="pt-1">
          {t("format.invalid")}
        </p>
      )}
    </div>
  );
}

function TextStyles({
  selection,
  commit,
}: {
  readonly selection: () => DraftRange | undefined;
  readonly commit: (change: DraftRange) => void;
}) {
  const { t } = useI18n();
  const select = selection;
  return (
    <>
      <select
        aria-label={t("format.style")}
        className="max-w-24 rounded-md bg-transparent px-1 py-1 text-xs text-foreground hover:bg-accent"
        value=""
        onChange={(e) => {
          const style = styles.find((s) => s === e.currentTarget.value);
          const range = select();
          if (style && range) commit(formatLines(range, style));
        }}
      >
        <option disabled value="">
          {t("format.style")}
        </option>
        {styles.slice(0, visibleStyleCount).map((key) => (
          <option key={key} value={key}>
            {t(formatLabels[key])}
          </option>
        ))}
      </select>
      {(["unordered", "ordered"] as const).map((key) => {
        const Icon = (key === "ordered" && ListOrdered) || List;
        const title = t(formatLabels[key]);
        return (
          <button
            type="button"
            key={key}
            className={toolClass}
            title={title}
            aria-label={title}
            onClick={() => {
              const range = select();
              if (range) commit(formatLines(range, key));
            }}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}
    </>
  );
}
