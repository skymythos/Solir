import { useMemo, useId, type KeyboardEvent } from "react";
import { FileText, History, Loader2, Search, X } from "lucide-react";
import type { FileSearchLine } from "@solir/stave";
import { useI18n } from "../../i18n";
import { createTextMatcher, type TextMatcher } from "../../primitives/findMatches";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";
import { SearchScope, SearchMask } from "./SearchScope";
import { ToolButton } from "../ui/ToolChrome";
import { SearchFolders } from "./SearchFolders";
import {
  useSearchForm,
  type ProjectSearch,
  type SearchForm,
  type SearchSeed,
} from "./useProjectSearch";

const maximumHits = 32;

type FormProps = { form: SearchForm };

function description(form: SearchForm) {
  if (form.wrong) return "contentSearch.invalidQuery";
  if (form.history.length) return "contentSearch.history";
  if (form.empty) return "contentSearch.empty";
  if (!form.result || form.result.status === "loading") return "tool.searching";
  if (form.result.status === "unsupported") return "contentSearch.unsupported";
  if (form.result.status === "invalidMask") return "contentSearch.invalidMask";
  if (form.result.status === "failed") return "contentSearch.failed";
  if (!form.count) return "tool.miss";
}

function SearchMessage({ form }: FormProps) {
  const { t } = useI18n();
  const key = description(form);
  if (!key) return null;
  if (key === "contentSearch.history") return <div className="px-2 pb-1 text-xs">{t(key)}</div>;
  if (key === "contentSearch.failed")
    return (
      <button
        type="button"
        className="w-full cursor-pointer rounded-lg p-4 text-xs hover:bg-secondary"
        onClick={() => form.change({})}
      >
        {t(key)}
      </button>
    );
  return (
    <output className="flex min-h-24 items-center justify-center gap-2 px-2 text-center text-sm">
      {key === "tool.searching" && <Loader2 className="size-4 animate-spin" />}
      {t(key)}
    </output>
  );
}

const markClass = "rounded-xs bg-amber-300/55 text-foreground dark:bg-amber-400/25";
function MatchedText({ text, matcher }: { text: string; matcher: TextMatcher }) {
  const { hits } = matcher(text, maximumHits);
  const result = [];
  let previous = 0;
  for (const { from, to } of hits) {
    result.push(
      text.slice(previous, from),
      <mark key={from} className={markClass}>
        {text.slice(from, to)}
      </mark>
    );
    previous = to;
  }
  result.push(text.slice(previous));
  return result;
}

function SearchLine({
  hit,
  id,
  matcher,
}: {
  hit: FileSearchLine;
  id: string;
  matcher: TextMatcher;
}) {
  const { before, match, after, path, line } = hit;
  return (
    <>
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <span
        className="min-w-0 flex-1 truncate font-mono text-[13px] whitespace-pre"
        id={id}
        title={before + match + after}
      >
        <span className="inline-flex max-w-[52%] justify-end overflow-hidden align-bottom whitespace-pre">
          <bdi className="shrink-0" dir="auto">
            {before.trimStart()}
          </bdi>
        </span>
        <MatchedText text={match + after} matcher={matcher} />
      </span>
      <span
        title={path}
        className="flex max-w-[36%] items-center truncate text-xs text-muted-foreground"
      >
        <span className="truncate [direction:rtl]">
          <bdi dir="auto">{path}</bdi>
        </span>
        <span>:{line}</span>
      </span>
    </>
  );
}

function keydown(form: SearchForm, event: KeyboardEvent<HTMLInputElement>) {
  if (!form.count || event.nativeEvent.isComposing) return;
  const key = event.key;
  if (!["ArrowDown", "ArrowUp", "Enter"].includes(key)) return;
  event.preventDefault();
  if (key === "Enter") return form.pick(form.index);
  let offset = 1;
  if (key === "ArrowUp") offset = -1;
  form.move((form.index + form.count + offset) % form.count);
}

function SearchResults({ form, list }: { form: SearchForm; list: string }) {
  const { t } = useI18n();
  const { query } = form.criteria;
  const matcher = useMemo(
    () =>
      createTextMatcher({
        query,
        sensitive: /\p{Uppercase}/u.test(query),
        whole: false,
        regex: false,
      }),
    [query]
  );
  return (
    <div className="solir-thin-scroll max-h-[min(420px,52vh)] min-h-0 overflow-auto p-1.5 text-muted-foreground">
      <SearchMessage form={form} />
      <section id={list} aria-label={t("contentSearch.resultList")}>
        {Array.from({ length: form.count }, (_, i) => {
          const active = i === form.index;
          const hit = form.matches[i];
          let label = form.history[i];
          if (hit) label = hit.path + ":" + hit.line;
          return (
            <button
              type="button"
              aria-current={active}
              aria-label={label}
              aria-describedby={hit && list + "-preview-" + i}
              id={list + "-" + i}
              key={list + "-" + i}
              tabIndex={-1}
              className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm text-foreground hover:bg-foreground/[0.045] aria-current:bg-foreground/[0.075]"
              ref={(node) => {
                if (active) node?.scrollIntoView?.({ block: "nearest" });
              }}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => form.pick(i)}
            >
              {hit && <SearchLine matcher={matcher} hit={hit} id={list + "-preview-" + i} />}
              {!hit && (
                <>
                  <History className="size-4 shrink-0 text-muted-foreground" />
                  <span className="truncate">{label}</span>
                </>
              )}
            </button>
          );
        })}
      </section>
      <output className="px-2 text-xs">
        {form.result?.limited && <p className="py-1.5">{t("contentSearch.limit")}</p>}
        {form.result?.skipped && <p className="py-1.5">{t("contentSearch.skipped")}</p>}
      </output>
    </div>
  );
}

function QueryPane({ form }: FormProps) {
  const { t } = useI18n();
  const id = useId();
  return (
    <>
      <div className="flex h-13 min-w-0 shrink-0 items-center gap-2.5 px-4">
        <Search className="size-4 shrink-0 text-muted-foreground" />
        <input
          ref={form.attach}
          type="search"
          aria-controls={id}
          aria-activedescendant={(form.count > 0 && id + "-" + form.index) || undefined}
          aria-autocomplete="list"
          value={form.criteria.query}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={t("contentSearch.title")}
          aria-label={t("contentSearch.title")}
          className="h-full min-w-0 flex-1 text-[15px] outline-none [&::-webkit-search-cancel-button]:hidden"
          onChange={(e) => form.change({ query: e.target.value })}
          onKeyDown={(e) => keydown(form, e)}
        />
        <ToolButton label={t("common.close")} onClick={form.close} className="size-6">
          <X />
        </ToolButton>
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-2.5 pb-2.5">
        <SearchScope form={form} />
        <SearchMask form={form} />
      </div>
      <SearchResults form={form} list={id} />
    </>
  );
}

function SearchDialog({ model, seed }: { model: ProjectSearch; seed: SearchSeed }) {
  const { t } = useI18n();
  const form = useSearchForm(model, seed);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) form.close();
      }}
    >
      <DialogContent
        showClose={false}
        aria-describedby={undefined}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          form.input.current?.focus();
          form.input.current?.select();
        }}
        onCloseAutoFocus={form.restore}
        onEscapeKeyDown={(event) => {
          if (event.isComposing) return event.preventDefault();
          if (!form.folders) return;
          event.preventDefault();
          form.chooseFolder(false);
        }}
        className="top-[min(18vh,150px)] flex max-h-[77vh] max-w-[640px] translate-y-0 flex-col gap-0 overflow-hidden bg-popover p-0 text-popover-foreground"
      >
        <DialogTitle className="sr-only">{t("contentSearch.title")}</DialogTitle>
        <div ref={form.request} className="flex min-h-0 flex-col">
          {form.folders && <SearchFolders form={form} />}
          {!form.folders && <QueryPane form={form} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function FindInFiles({ model }: { model: ProjectSearch }) {
  if (!model.seed) return null;
  return <SearchDialog model={model} seed={model.seed} />;
}
