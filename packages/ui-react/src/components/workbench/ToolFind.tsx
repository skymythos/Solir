import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import {
  CaseSensitive,
  FolderSearch,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Regex,
  WholeWord,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import type { SearchFlags, SearchResult } from "../../primitives/findMatches";
import { cn } from "../../lib/utils";
import { ToolButton } from "./ToolChrome";

const initialFlags: SearchFlags = { query: "", sensitive: false, regex: false, whole: false };

export function useToolFind() {
  const [open, setOpen] = useState(false);
  const [replace, setReplace] = useState(false);
  const [value, setValue] = useState("");
  const [flags, setFlags] = useState(initialFlags);
  const [position, setPosition] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const attach = useCallback((node: HTMLInputElement | null) => {
    input.current = node;
    node?.focus();
    node?.select();
  }, []);
  function show(replacing = false, text?: string) {
    if (text) change({ query: text });
    setOpen(true);
    setReplace(replacing);
    input.current?.focus();
    input.current?.select();
  }
  function change(patch: Partial<SearchFlags>) {
    setFlags((current) => ({ ...current, ...patch }));
    setPosition(0);
  }
  function step(delta: number, total: number) {
    if (total) setPosition((current) => (Math.min(current, total - 1) + delta + total) % total);
  }
  return {
    open,
    show,
    close: () => setOpen(false),
    flags,
    change,
    replace,
    setReplace,
    value,
    setValue,
    attach,
    position,
    step,
    setPosition,
  };
}
export type ToolFindState = ReturnType<typeof useToolFind>;

interface FindProps {
  readonly find: ToolFindState;
  readonly label: string;
  readonly result?: SearchResult;
  readonly onClose: () => void;
  readonly onFindFiles?: (text: string) => void;
  readonly onReplace?: (all: boolean) => void;
  readonly onStep?: (direction: number) => void;
  readonly message?: string;
  readonly advanced?: boolean;
  readonly className?: string;
}

const errorKeys = { invalid: "tool.invalid", slow: "tool.slow", noRegex: "tool.noRegex" } as const;
function FindCount({ result, find, message }: FindProps) {
  const { t } = useI18n();
  if (!find.flags.query) return null;
  if (message) return <span>{message}</span>;
  if (!result) return null;
  if (result.pending) return t("tool.searching");
  if (result.failure) return t(errorKeys[result.failure]);
  const total = result.hits.length;
  if (!total) return t("tool.miss");
  return (
    <>
      {Math.min(total, find.position + 1)} / {total}
      {result.clipped && "+"}
    </>
  );
}

const modes = [
  { key: "sensitive", icon: CaseSensitive, label: "tool.case" },
  { key: "whole", icon: WholeWord, label: "tool.word" },
  { key: "regex", icon: Regex, label: "tool.regex" },
] as const;

function FindModes({ find, advanced }: FindProps) {
  const { t } = useI18n();
  const visible = modes.slice(0, 1);
  if (advanced) return modes.map(button);
  return visible.map(button);

  function button({ key, icon: Icon, label }: (typeof modes)[number]) {
    return (
      <ToolButton
        key={key}
        label={t(label)}
        active={find.flags[key]}
        className="size-6 aria-pressed:bg-blue-500/10 aria-pressed:text-blue-500"
        onClick={() => find.change({ [key]: !find.flags[key] })}
      >
        <Icon />
      </ToolButton>
    );
  }
}

function ReplaceBar({ find, onReplace, result }: FindProps) {
  const { t } = useI18n();
  if (!onReplace || !find.replace) return null;
  const disabled = !result?.hits.length;
  return (
    <div className="flex h-9 items-center gap-1 border-t border-border ps-7 pe-1">
      <input
        className="min-w-0 flex-1 bg-transparent outline-none"
        value={find.value}
        onChange={(e) => find.setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onReplace(e.metaKey || e.ctrlKey);
          }
        }}
        aria-label={t("tool.replaceWith")}
        placeholder={t("tool.replaceWith")}
      />
      <ToolButton
        className="w-auto px-1.5"
        label={t("tool.replace")}
        disabled={disabled}
        onClick={() => onReplace(false)}
      >
        {t("tool.replace")}
      </ToolButton>
      <ToolButton
        className="w-auto px-1.5"
        label={t("tool.replaceAll")}
        disabled={disabled || result?.clipped}
        onClick={() => onReplace(true)}
      >
        {t("tool.replaceAll")}
      </ToolButton>
    </div>
  );
}

export function ToolFind(props: FindProps) {
  const { find, label, result, onStep, onClose, onReplace } = props;
  const { t } = useI18n();
  if (!find.open) return null;
  const disabled = !find.flags.query || Boolean(result && !result.hits.length);
  const step = onStep ?? ((direction: number) => find.step(direction, result?.hits.length ?? 0));
  const keydown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    if (event.shiftKey) return step(-1);
    step(1);
  };
  function exit() {
    find.close();
    onClose();
  }
  return (
    <search
      aria-label={label}
      className={cn(
        "z-20 w-[min(420px,calc(100%-16px))] rounded-xl border border-border bg-popover/95 text-xs text-popover-foreground shadow-lg backdrop-blur-sm",
        props.className
      )}
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          e.preventDefault();
          exit();
        }
      }}
    >
      <div className="flex h-[42px] items-center gap-0.5 px-1.5">
        {onReplace && (
          <ToolButton
            label={t("tool.replace")}
            active={find.replace}
            className="size-5"
            onClick={() => find.setReplace(!find.replace)}
          >
            {find.replace && <ChevronDown />}
            {!find.replace && <ChevronRight />}
          </ToolButton>
        )}
        <input
          aria-label={label}
          ref={find.attach}
          placeholder={label + "…"}
          value={find.flags.query}
          onChange={(e) => find.change({ query: e.target.value })}
          onKeyDown={keydown}
          className="h-7 min-w-8 flex-1 bg-transparent ps-1.5 text-[13px] outline-none placeholder:text-muted-foreground"
        />
        <FindModes {...props} />
        <output className="mx-1 min-w-0 truncate text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
          <FindCount {...props} />
        </output>
        <ToolButton label={t("tool.previous")} disabled={disabled} onClick={() => step(-1)}>
          <ChevronUp />
        </ToolButton>
        <ToolButton label={t("tool.next")} disabled={disabled} onClick={() => step(1)}>
          <ChevronDown />
        </ToolButton>
        {props.onFindFiles && (
          <ToolButton
            label={t("contentSearch.action")}
            onClick={() => props.onFindFiles?.(find.flags.query)}
          >
            <FolderSearch />
          </ToolButton>
        )}
        <ToolButton label={t("tool.findClose")} onClick={exit}>
          <X />
        </ToolButton>
      </div>
      <ReplaceBar {...props} />
    </search>
  );
}
