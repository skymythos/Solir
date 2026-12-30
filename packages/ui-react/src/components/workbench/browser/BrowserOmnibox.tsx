import { browserLimits } from "@solir/stave";
import type { FocusEvent } from "react";
import { useAddress } from "./useBrowserAddress";
import { AddressSuggestions } from "./AddressSuggestions";
import { cn } from "../../../lib/utils";
import { useI18n } from "../../../i18n";
import { BrowserSite, BrowserExternal } from "./BrowserSite";
import { displayAddress } from "./browserSuggestions";
import type { BrowserSurface } from "./useBrowserSurface";

function AddressText({ m, current }: { m: BrowserSurface; current: string }) {
  const address = displayAddress(current);
  if (m.tab?.failure?.reason !== "certificate") return address;
  const scheme = current.match(/^https?:\/\//i)?.[0] ?? "";
  return (
    <>
      <span className="text-destructive line-through">{scheme}</span>
      {address.replace(/^http:\/\//i, "")}
    </>
  );
}

function activeOption(id: string, index: number, visible: boolean) {
  if (visible && index >= 0) return id + "-" + index;
}

export function BrowserOmnibox({ m }: { m: BrowserSurface }) {
  const { t } = useI18n();
  const {
    id,
    current,
    editing,
    items,
    visible,
    index,
    keydown,
    choose,
    forget,
    change,
    edit,
    attach,
    point,
    value,
  } = useAddress(m);
  function blur(event: FocusEvent<HTMLInputElement | HTMLButtonElement>) {
    if (event.currentTarget.form?.contains(event.relatedTarget)) return;
    change(null);
  }
  const active = activeOption(id, index, visible && items.length > 0);
  let controls;
  if (visible) controls = id;
  return (
    <form
      className="group/address mx-auto flex min-w-0 max-w-[770px] flex-1 items-center rounded-lg hover:bg-secondary/75 focus-within:bg-secondary focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring"
      onSubmit={(event) => {
        event.preventDefault();
        const item = items[index];
        if (item) choose(item.url);
      }}
    >
      {(!editing || m.mode === "sandbox_preview") && <BrowserSite key={current} m={m} />}
      <div className="relative min-w-0 flex-1">
        {!editing && (
          <span className="pointer-events-none absolute inset-0 truncate px-2.5 text-center text-xs leading-7 text-foreground/80">
            <AddressText current={current} m={m} />
          </span>
        )}
        <input
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          maxLength={browserLimits.urlChars}
          ref={attach}
          aria-label={t("browser.urlInputAria")}
          placeholder={t("browser.urlPlaceholder")}
          dir="ltr"
          aria-controls={controls}
          aria-activedescendant={active}
          aria-autocomplete="both"
          value={value}
          onFocus={(event) => {
            if (editing) return;
            change(current);
            event.currentTarget.select();
          }}
          onMouseUp={(event) => {
            if (
              editing &&
              event.currentTarget.selectionEnd === current.length &&
              !event.currentTarget.selectionStart
            )
              event.preventDefault();
          }}
          onBlur={blur}
          onChange={edit}
          onKeyDown={keydown}
          className={cn(
            "h-7 w-full min-w-0 flex-1 truncate rounded-lg bg-transparent px-2.5 text-center text-[12px] text-transparent outline-none placeholder:text-muted-foreground",
            editing && "text-start text-foreground"
          )}
        />
      </div>
      {!editing && <BrowserExternal m={m} />}
      {visible && (
        <AddressSuggestions
          onBlur={blur}
          id={id}
          items={items}
          selected={index}
          choose={choose}
          forget={forget}
          point={point}
        />
      )}
    </form>
  );
}
