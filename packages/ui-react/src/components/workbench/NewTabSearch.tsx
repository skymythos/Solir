import { useRef, useId, useMemo, useState, useCallback, type KeyboardEvent } from "react";
import { ArrowUpRight, Search } from "lucide-react";
import { useI18n } from "../../i18n";
import { useToolKeys } from "../ui/ToolChrome";
import { BrowserProfileMenu, type BrowserProfileChoice } from "./browser/BrowserProfileMenu";
import { cn } from "../../lib/utils";
import {
  searchLauncher,
  suggestedFiles,
  type LauncherContext,
  type LaunchResult,
  type LaunchTarget,
} from "../../lib/newTabHelpers";

interface SearchProps {
  readonly context: LauncherContext;
  readonly onChoose: (target: LaunchTarget) => void;
}

function ResultRow({
  entry,
  index,
  active,
  id,
  onChoose,
  onHighlight,
}: {
  readonly entry: LaunchResult;
  readonly index: number;
  readonly active: boolean;
  readonly id: string;
  readonly onChoose: SearchProps["onChoose"];
  readonly onHighlight: (index: number) => void;
}) {
  const reveal = useCallback(
    (node: HTMLButtonElement | null) => {
      if (active) node?.scrollIntoView?.({ block: "nearest" });
    },
    [active]
  );
  return (
    <button
      id={id}
      title={entry.detail || entry.title}
      aria-current={active}
      type="button"
      tabIndex={-1}
      ref={reveal}
      className={cn(
        "flex min-h-9 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-1 text-left text-[13px] outline-none",
        active && "bg-accent"
      )}
      onMouseMove={(event) => {
        if (event.movementX || event.movementY) onHighlight(index);
      }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => onChoose(entry.target)}
    >
      <entry.icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-1 flex-col @md:flex-row @md:items-center @md:gap-2.5">
        <span className="min-w-0 truncate">{entry.title}</span>
        {entry.detail && entry.detail !== entry.title && (
          <span className="truncate text-xs text-muted-foreground @md:min-w-16 @md:flex-1">
            {entry.detail}
          </span>
        )}
      </span>
      {entry.target.kind === "tab" && (
        <ArrowUpRight className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      )}
    </button>
  );
}

function highlightIndex(highlight: number, query: string, results: LaunchResult[]) {
  if (results[highlight]) return highlight;
  if (!query.trim() || !results[0] || ["search", "action:browser"].includes(results[0].id))
    return -1;
  return 0;
}

function isComposing(event: KeyboardEvent<HTMLInputElement>) {
  return event.nativeEvent.isComposing || event.keyCode === 229;
}

function useSearchFocus() {
  const field = useRef<HTMLInputElement | null>(null);
  const keys = useToolKeys((event) => {
    if ((!event.metaKey && !event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "l")
      return false;
    field.current?.focus();
    field.current?.select();
    return true;
  });
  const focus = useCallback((input: HTMLInputElement | null) => {
    field.current = input;
    if (document.activeElement?.getAttribute("role") !== "tab")
      input?.focus({ preventScroll: true });
  }, []);
  return { field, keys, focus };
}

export function NewTabSearch({
  context,
  onChoose,
  profile,
}: SearchProps & { profile?: BrowserProfileChoice }) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const results = useMemo(() => searchLauncher(context, query), [context, query]);
  const show = open && (results.length > 0 || Boolean(query.trim()));
  const dismissible = show || Boolean(query);
  const listId = useId();
  const selected = highlightIndex(highlight, query, results);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (isComposing(e)) return;
    if (e.key === "Escape" && dismissible) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      setQuery("");
      setHighlight(-1);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const entry = results[selected];
      if (show && entry) onChoose(entry.target);
      return;
    }
    if (!results.length || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const count = results.length;
    let next = (selected + 1) % count;
    if (e.key === "ArrowUp") next = (Math.max(0, selected) + count - 1) % count;
    setHighlight(next);
    setOpen(true);
  };
  const { field, keys, focus } = useSearchFocus();
  let controls: string | undefined;
  if (show) controls = listId;
  let activeId: string | undefined;
  if (show && selected >= 0) activeId = listId + "-" + selected;
  return (
    <div ref={keys} className="relative min-w-0">
      <div className="flex h-12 items-center gap-2 rounded-full border border-border bg-card pr-4 pl-3.25 shadow-[0_2px_8px_rgba(0,0,0,0.04)] transition-colors focus-within:border-border-strong dark:bg-secondary">
        <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={focus}
          type="search"
          aria-label={t("workbench.omniboxPlaceholder")}
          aria-autocomplete="list"
          aria-controls={controls}
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          placeholder={t("workbench.omniboxPlaceholder")}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] leading-[18px] outline-none select-text placeholder:text-muted-foreground"
          value={query}
          onKeyDown={onKeyDown}
          onClick={() => setOpen(true)}
          onFocus={() => {
            if (query) setOpen(true);
          }}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            setHighlight(-1);
            setOpen(true);
          }}
        />
        {profile && <BrowserProfileMenu {...profile} focus={() => field.current?.focus()} />}
      </div>
      {show && (
        <SearchResults
          localOnly={!context.browser}
          listId={listId}
          results={results}
          selected={selected}
          onChoose={onChoose}
          onHighlight={setHighlight}
        />
      )}
    </div>
  );
}

function SearchResults({
  localOnly,
  listId,
  results,
  selected,
  onChoose,
  onHighlight,
}: {
  readonly localOnly: boolean;
  readonly listId: string;
  readonly results: readonly LaunchResult[];
  readonly selected: number;
  readonly onChoose: SearchProps["onChoose"];
  readonly onHighlight: (index: number) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="solir-thin-scroll absolute inset-x-0 top-full z-10 mt-1 max-h-[min(45cqh,22rem)] overflow-y-auto rounded-2xl border border-border bg-popover p-1 shadow-lg">
      {!results.length && (
        <output className="block p-2.5 text-[13px] text-muted-foreground">
          {localOnly && t("workbench.noMatchingFiles")}
          {!localOnly && t("workbench.noResults")}
        </output>
      )}
      <fieldset id={listId} aria-label={t("workbench.searchResults")} className="w-full min-w-0">
        {results.map((entry, index) => (
          <ResultRow
            key={entry.id}
            id={listId + "-" + index}
            entry={entry}
            index={index}
            active={selected === index}
            onChoose={onChoose}
            onHighlight={onHighlight}
          />
        ))}
      </fieldset>
    </div>
  );
}

export function SuggestedFiles({ context, onChoose }: SearchProps) {
  const { t } = useI18n();
  const items = suggestedFiles(context);
  if (!items.length) return null;
  return (
    <section aria-label={t("workbench.suggested")} className="flex flex-col gap-3">
      <h3 className="text-[13px] font-medium text-muted-foreground">{t("workbench.suggested")}</h3>
      <div className="flex flex-col">
        {items.map((entry) => (
          <button
            type="button"
            key={entry.id}
            onClick={() => onChoose(entry.target)}
            title={entry.detail}
            className="relative -mx-3 -mt-px flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-border/60 last:after:hidden hover:bg-accent hover:after:hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-secondary text-muted-foreground">
              <entry.icon className="size-5" />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="truncate text-[13px] leading-5">{entry.title}</span>
              {entry.title !== entry.detail && (
                <span className="truncate text-xs leading-4 text-muted-foreground">
                  {entry.detail}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
