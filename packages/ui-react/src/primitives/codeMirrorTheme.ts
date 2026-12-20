import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

export const setHighlightLineEffect = StateEffect.define<number | null>();

const highlightedLineDecoration = Decoration.line({
  attributes: {
    class: "cm-solir-highlighted-line",
    "data-highlighted-line": "true",
  },
});

export const highlightLineField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (!effect.is(setHighlightLineEffect)) continue;
      const lineNum = effect.value;
      if (lineNum === null || lineNum < 1 || lineNum > tr.state.doc.lines) {
        next = Decoration.none;
        continue;
      }
      const line = tr.state.doc.line(lineNum);
      next = Decoration.set([highlightedLineDecoration.range(line.from)]);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export const solirEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--card)",
    color: "var(--foreground)",
    fontFamily: "var(--font-mono)",
    fontSize: "13px",
  },
  ".cm-scroller": {
    overflow: "auto",
    lineHeight: "20px",
    fontFamily: "var(--font-mono)",
  },
  ".cm-content": {
    padding: "6px 0",
    caretColor: "var(--foreground)",
  },
  ".cm-line": {
    padding: "0 10px",
  },
  ".cm-gutters": {
    backgroundColor: "var(--card)",
    color: "var(--muted-foreground)",
    borderRight: "1px solid var(--border)",
    fontSize: "11px",
    fontVariantNumeric: "tabular-nums",
    userSelect: "none",
  },
  ".cm-activeLineGutter": {
    backgroundColor: "var(--accent)",
    color: "var(--foreground)",
  },
  ".cm-activeLine": {
    backgroundColor: "var(--accent)",
  },
  ".cm-selectionBackground, ::selection": {
    backgroundColor: "var(--accent)",
  },
  ".cm-focused": {
    outline: "none",
  },
  ".cm-solir-highlighted-line": {
    backgroundColor: "color-mix(in srgb, var(--primary) 15%, transparent)",
    boxShadow: "inset 2px 0 0 var(--primary)",
  },
  ".cm-panels": {
    backgroundColor: "var(--secondary)",
    color: "var(--foreground)",
    borderTop: "1px solid var(--border)",
  },
});
