import type { FocusEvent, KeyboardEvent } from "react";
import { Clock3, Globe, Search, Star, X } from "lucide-react";
import { useI18n } from "../../../i18n";
import { useTabMenu } from "../../ui/useTabMenu";
import { displayAddress, type Suggestion } from "./browserSuggestions";

const icons = { link: Globe, saved: Star, recent: Clock3, search: Search };

interface ResultsProps {
  onBlur: (event: FocusEvent<HTMLButtonElement>) => void;
  id: string;
  items: readonly Suggestion[];
  selected: number;
  choose: (url: string) => void;
  forget: (url: string) => void;
  point: (url: string) => void;
}

export function focusSuggestionAction(event: KeyboardEvent<HTMLInputElement>) {
  if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
  const form = event.currentTarget.form;
  const action =
    form?.querySelector<HTMLButtonElement>("button[data-remove-visit][data-selected=true]") ??
    form?.querySelector<HTMLButtonElement>("button[data-remove-visit]");
  if (!action) return;
  event.preventDefault();
  action.focus();
}

export function AddressSuggestions({
  id,
  items,
  selected,
  choose,
  forget,
  point,
  onBlur,
}: ResultsProps) {
  const { t } = useI18n();
  const menu = useTabMenu();
  return (
    <div
      ref={menu.ref}
      className="absolute inset-x-2 top-full z-40 rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-lg"
    >
      {!items.length && (
        <p role="alert" className="px-3 py-2 text-muted-foreground">
          {t("page.invalid")}
        </p>
      )}
      <div className="solir-thin-scroll max-h-[min(50vh,24rem)] overflow-y-auto">
        <ul className="w-full" id={id} aria-label={t("page.suggestions")}>
          {items.map(({ kind, name, url }, index) => {
            const Icon = icons[kind];
            let title = name;
            if (kind === "search") title = t("page.search", { query: name });
            return (
              <li
                key={url}
                className="group/suggestion relative rounded-lg hover:bg-accent"
                onPointerMove={(event) => {
                  if (event.pointerType === "mouse" && selected !== index) point(url);
                }}
              >
                <button
                  aria-current={selected === index}
                  id={id + "-" + index}
                  ref={(node) => {
                    if (node && selected === index) node.scrollIntoView?.({ block: "nearest" });
                  }}
                  type="button"
                  tabIndex={-1}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => choose(url)}
                  className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 pe-9 text-start text-[13px] aria-current:bg-secondary"
                >
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{title}</span>
                  {(kind === "saved" || kind === "recent") && (
                    <span className="min-w-0 truncate text-muted-foreground">
                      {displayAddress(url)}
                    </span>
                  )}
                </button>
                {kind === "recent" && (
                  <button
                    data-remove-visit=""
                    data-selected={selected === index}
                    onBlur={onBlur}
                    onKeyDown={(event) => {
                      if (event.key !== "Escape" && !(event.key === "Tab" && event.shiftKey))
                        return;
                      event.preventDefault();
                      event.currentTarget.form?.querySelector("input")?.focus();
                    }}
                    type="button"
                    aria-label={t("page.removeSuggestion", { suggestion: name })}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => forget(url)}
                    className="absolute end-2 top-1/2 -translate-y-1/2 grid size-5 cursor-pointer place-items-center rounded-full text-muted-foreground opacity-0 hover:bg-foreground/10 group-hover/suggestion:opacity-100 focus-visible:opacity-100 data-[selected=true]:opacity-100"
                  >
                    <X className="size-3.5" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
