import { useState, useCallback, useId, type KeyboardEvent, type ChangeEvent } from "react";
import { focusSuggestionAction } from "./AddressSuggestions";
import {
  browserSuggestions,
  inlinePreview,
  keyboardPreview,
  type AddressPreview,
} from "./browserSuggestions";
import type { BrowserSurface } from "./useBrowserSurface";

function canComplete(event: Event, field: HTMLInputElement) {
  if (!(event instanceof InputEvent) || event.inputType !== "insertText" || event.isComposing)
    return false;
  return field.selectionStart === field.value.length && field.selectionEnd === field.value.length;
}

function showResults(draft: string | null, current: string) {
  return !!draft?.trim() && current !== draft;
}

export function useAddress(m: BrowserSurface) {
  const id = useId();
  const current = m.tab?.url ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [selected, select] = useState("");
  const [preview, show] = useState<AddressPreview>();
  const editing = draft !== null;
  const items = browserSuggestions(draft ?? "", m.library, m.mode === "user");
  const visible = showResults(draft, current);
  let index = 0;
  if (selected) index = items.findIndex((item) => item.url === selected);
  function change(text: string | null, suggestion?: AddressPreview) {
    setDraft(text);
    select(suggestion?.url ?? "");
    show(suggestion);
  }
  function edit(event: ChangeEvent<HTMLInputElement>) {
    const field = event.currentTarget;
    if (!canComplete(event.nativeEvent, field)) return change(field.value);
    const choices = browserSuggestions(field.value, m.library, m.mode === "user");
    change(field.value, inlinePreview(field.value, choices));
  }
  function forget(url: string) {
    if (!items.some((item) => item.kind === "recent" && item.url === url)) return;
    if (url === selected || url === preview?.url) change(draft);
    void m.apply({ action: "forget", url });
    m.address.current?.focus();
  }
  function close() {
    change(null);
    m.address.current?.blur();
  }
  function choose(url: string, newTab = false) {
    close();
    m.open(url, newTab);
  }
  function step(event: KeyboardEvent<HTMLInputElement>) {
    if (!items.length || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const delta = 1 - 2 * Number(event.key === "ArrowUp");
    const next = items[(index + delta + items.length) % items.length];
    if (!next) return;
    select(next.url);
    show(keyboardPreview(draft ?? "", next));
  }
  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      return close();
    }
    if (event.key === "Enter" && event.metaKey) {
      event.preventDefault();
      const item = items[index];
      if (item) choose(item.url, true);
      return;
    }
    if (!visible) return;
    if (event.key === "Tab") return focusSuggestionAction(event);
    step(event);
  }
  let activePreview = preview;
  if (preview && !items.some((item) => item.url === preview.url)) activePreview = undefined;
  const value = activePreview?.value ?? draft ?? current;
  const { address: addressRef } = m;
  const attach = useCallback(
    (input: HTMLInputElement | null) => {
      addressRef.current = input;
      if (input && activePreview && document.activeElement === input)
        input.setSelectionRange(activePreview.start, activePreview.value.length);
    },
    [addressRef, activePreview]
  );
  return {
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
    point: select,
    value,
  };
}
