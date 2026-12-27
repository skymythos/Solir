import { useEffect, useRef, type RefObject } from "react";
import { Compartment, StateEffect } from "@codemirror/state";
import { getChunks, goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge";
import { EditorView } from "@codemirror/view";
import { useI18n } from "../i18n";

const editorDiffBudget = { scanLimit: 1000, timeout: 100 } as const;

export interface ComparisonPosition {
  index: number;
  count: number;
}
export interface ComparisonOptions {
  readonly original?: string;
  readonly onComparison?: (position: ComparisonPosition) => void;
  readonly readOnly?: boolean;
}

function position(view: EditorView) {
  const chunks = getChunks(view.state)?.chunks ?? [];
  const head = view.state.selection.main.head;
  const index = chunks.findIndex((chunk) => head >= chunk.fromB && head <= chunk.toB);
  return { index: index + 1, count: chunks.length };
}

export function navigateChange(view: EditorView, delta: number) {
  if (delta < 0) goToPreviousChunk(view);
  if (delta > 0) goToNextChunk(view);
  view.focus();
}

function controls(accept: string, reject: string) {
  return (type: "accept" | "reject", run: (event: MouseEvent) => void) => {
    const button = document.createElement("button");
    button.type = "button";
    button.name = type;
    button.title = { accept, reject }[type];
    button.setAttribute("aria-label", button.title);
    button.textContent = { accept: "✓", reject: "×" }[type];
    button.addEventListener("click", run);
    return button;
  };
}

export function useEditorComparison(
  viewRef: RefObject<EditorView | null>,
  { original, onComparison, readOnly }: ComparisonOptions
) {
  const { t } = useI18n();
  const accept = t("viewer.accept"),
    reject = t("viewer.reject");
  const compartment = useRef(new Compartment());
  useEffect(() => {
    const view = viewRef.current;
    if (!view || original === undefined || !onComparison) return;
    const part = compartment.current;
    const merge = unifiedMergeView({
      original,
      diffConfig: editorDiffBudget,
      mergeControls: !readOnly && controls(accept, reject),
    });
    let last: ComparisonPosition | undefined;
    const report = () => {
      const next = position(view);
      if (last?.index === next.index && last.count === next.count) return;
      last = next;
      onComparison(next);
    };
    const extension = [merge, EditorView.updateListener.of(report)];
    let effect = part.reconfigure(extension);
    if (!part.get(view.state)) effect = StateEffect.appendConfig.of(part.of(extension));
    view.dispatch({ effects: effect });
    report();
    return () => {
      if (view.dom.isConnected) view.dispatch({ effects: part.reconfigure([]) });
    };
  }, [accept, reject, viewRef, original, onComparison, readOnly]);
}
