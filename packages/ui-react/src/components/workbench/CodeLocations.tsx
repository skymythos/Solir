import { Anchor } from "@radix-ui/react-popover";
import { Loader2 } from "lucide-react";
import { useMemo, useRef, useCallback } from "react";
import { Choices, focusResult } from "./LocationChoices";
import type { NavigationQuery } from "@solir/stave";
import { useI18n } from "../../i18n";
import { Popover, PopoverContent } from "../ui/popover";
import { Button } from "../ui/button";
import { LocationFooter } from "./LocationFooter";
import { statusKey } from "./useCodeNavigation";
import { useLocationResults } from "./useLocationResults";
import type { FileViewer } from "./useFileViewer";

const titles = {
  definition: "codeNav.definitions",
  typeDefinition: "codeNav.typeDefinitions",
  references: "codeNav.usages",
  implementation: "codeNav.implementations",
  status: "codeNav.title",
  prepare: "codeNav.title",
} as const;

type Props = { m: FileViewer; query: NavigationQuery };
type Results = ReturnType<typeof useLocationResults>;

function Empty({ m, query }: Props) {
  const { t } = useI18n();
  if (!query.reply && !query.error)
    return (
      <output className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t("codeNav.waiting")}
      </output>
    );
  if (query.action === "references" && !query.error)
    return (
      <output className="flex flex-1 items-center justify-center p-3 text-sm text-muted-foreground">
        {t("codeNav.noUsages")}
      </output>
    );
  let message = t("codeNav.empty");
  if (query.error) message = t(statusKey(query.error));
  return (
    <div className="flex flex-col items-start gap-3 p-3 text-sm">
      <output className="text-muted-foreground">{message}</output>
      <Retry m={m} query={query} />
    </div>
  );
}

function Retry({ m, query }: Props) {
  const { t } = useI18n();
  const nav = m.navigation;
  const setup = ["paused", "unavailable", "missing", "runtime"].includes(query.error ?? "");
  const retry = query.error !== "unsupported" && query.action !== "status";
  return (
    <div className="flex flex-wrap gap-1">
      {retry && (
        <Button variant="ghost" size="sm" onClick={() => nav.request(query.action, query.origin)}>
          {t("codeNav.retry")}
        </Button>
      )}
      {setup && (
        <Button variant="ghost" size="sm" onClick={nav.settings}>
          {t("codeNav.settings")}
        </Button>
      )}
    </div>
  );
}

function ReferenceTabs({ results }: { results: Results }) {
  const { t } = useI18n();
  const { filter, select, groups, panel } = results;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border p-2 select-none">
      <div
        role="tablist"
        aria-label={t("codeNav.filter")}
        className="flex flex-wrap items-center gap-1"
      >
        {groups.map((k) => (
          <button
            key={k.id}
            role="tab"
            type="button"
            id={panel + k.id}
            aria-controls={panel}
            tabIndex={Number(k.id === filter) - 1}
            aria-selected={filter === k.id}
            onClick={() => select(k.id)}
            className="cursor-pointer rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground aria-selected:bg-accent aria-selected:text-foreground"
          >
            {t(k.label)}
          </button>
        ))}
      </div>
      <kbd className="ms-auto rounded border border-border px-1 font-sans text-[11px] text-muted-foreground">
        {t("codeNav.switch")}
      </kbd>
    </div>
  );
}

function ResultList({ m, query, results }: Props & { results: Results }) {
  const { t } = useI18n();
  const { options, filters, filter, panel, initial, start, end, earlier, later } = results;
  function choose(index: number) {
    void m.dispatch({ kind: "navigation.choose", requestId: query.id, index });
  }
  if (!options.length || query.error) return <Empty m={m} query={query} />;
  let tabs = {};
  if (filters) tabs = { role: "tabpanel", "aria-labelledby": panel + filter };
  return (
    <>
      {filters && <ReferenceTabs results={results} />}
      <div
        {...tabs}
        id={panel}
        ref={focusResult}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto p-1"
      >
        {start > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => earlier((value) => value + 1)}
          >
            {t("codeNav.previous")}
          </Button>
        )}
        <Choices
          rows={options.slice(start, end)}
          initial={initial}
          all={results.rows}
          choose={choose}
        />
        {end < options.length && (
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => later((value) => value + 1)}
          >
            {t("codeNav.more")}
          </Button>
        )}
      </div>
    </>
  );
}

type Resize = (el: HTMLDivElement | null) => void;
function LocationPicker({ m, query, resize }: Props & { resize: Resize }) {
  const { t } = useI18n();
  const { navigation: nav, tools } = m;
  const results = useLocationResults(query, nav.trail);
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => tools.current?.anchorRect(query.origin) ?? new DOMRect(),
      },
    }),
    [tools, query.origin]
  );
  const references = query.action === "references";
  const resizable = references && Boolean(query.reply || query.error);
  let side: "top" | "bottom" = "top";
  if (references) side = "bottom";
  return (
    <Popover
      open
      onOpenChange={(open) => {
        if (!open) nav.dismiss();
      }}
    >
      <Anchor virtualRef={anchor} />
      <PopoverContent
        ref={(resizable && resize) || undefined}
        data-resizable={resizable}
        aria-label={t(titles[query.action])}
        className="flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-[min(34rem,92vw)] max-w-[var(--radix-popover-content-available-width)] flex-col overflow-hidden rounded-xl p-0 data-[resizable=true]:min-h-[min(7rem,var(--radix-popover-content-available-height))] data-[resizable=true]:min-w-[min(24rem,92vw)] data-[resizable=true]:resize"
        align="start"
        side={side}
        onKeyDown={results.keydown}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          focusResult(e.currentTarget as HTMLDivElement);
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          tools.current?.focus();
        }}
      >
        <ResultList m={m} query={query} results={results} />
        <LocationFooter m={m} query={query} count={results.options.length} />
      </PopoverContent>
    </Popover>
  );
}

export function CodeLocations({ m }: { m: FileViewer }) {
  const { query } = m.navigation;
  const size = useRef({ width: "", height: "" });
  const resize = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    Object.assign(node.style, size.current);
    return () => {
      size.current = { width: node.style.width, height: node.style.height };
    };
  }, []);
  if (!query) return null;
  return <LocationPicker m={m} query={query} key={query.id} resize={resize} />;
}
