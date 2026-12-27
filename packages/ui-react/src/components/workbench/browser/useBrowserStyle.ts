import { agentControlledPage } from "@solir/stave";
import type { BrowserAnnotationItem, BrowserStyle, StyleKey, StyleLength } from "@solir/stave";
import { useDispatch, useSlice } from "../../../primitives/StaveContext";
import { useI18n } from "../../../i18n";

export function useBrowserStyle(item: BrowserAnnotationItem) {
  const dispatch = useDispatch();
  const { t } = useI18n();
  const { id, tabId } = item;
  const live = useSlice((s) =>
    s.browserTabs.some((tab) => tab.tabId === tabId && !agentControlledPage(tab) && !tab.suspended)
  );
  const basis = item.basis ?? {};
  const style = item.draftStyle ?? item.style ?? {};
  const available = live && !item.area && Object.keys(basis).length > 0;
  const adjusting = !!item.adjusting && available;
  const original = (key: StyleKey) => basis[key];
  const supports = (key: StyleKey) => original(key) !== undefined;
  const value = (key: StyleKey) => style[key] ?? original(key) ?? "";
  const changed = (key: StyleKey) => Object.hasOwn(style, key);
  function show(open: boolean, preview = style) {
    void dispatch({ kind: "browser.adjustAnnotation", id, style: preview, adjusting: open });
  }
  function set(patch: BrowserStyle) {
    const next = { ...style };
    for (const key of Object.keys(patch) as StyleKey[]) {
      const change = patch[key];
      if (change === undefined || change === original(key)) delete next[key];
      else next[key] = change;
    }
    show(true, next);
  }
  const reset = (key: StyleKey) => set({ [key]: undefined });
  const number = (key: StyleLength) => Number.parseFloat(value(key)) || 0;
  const count = Object.keys(style).length;
  let label = t("adjust.count", { count: String(count) });
  if (count === 1) label = t("adjust.single");
  return {
    available,
    adjusting,
    style,
    count,
    label,
    changed,
    supports,
    reset,
    number,
    value,
    set,
    show,
  };
}

export type Adjustment = ReturnType<typeof useBrowserStyle>;
export type AdjustProps = { model: Adjustment };
