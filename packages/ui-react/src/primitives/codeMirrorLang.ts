import { css } from "@codemirror/lang-css";
import { go } from "@codemirror/lang-go";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

const EXTENSION_LANG_FACTORIES: Readonly<Record<string, () => Extension>> = {
  js: () => javascript(),
  mjs: () => javascript(),
  cjs: () => javascript(),
  jsx: () => javascript({ jsx: true }),
  ts: () => javascript({ typescript: true }),
  mts: () => javascript({ typescript: true }),
  cts: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  json: () => json(),
  md: () => markdown(),
  mdx: () => markdown(),
  py: () => python(),
  rs: () => rust(),
  go: () => go(),
  html: () => html(),
  htm: () => html(),
  css: () => css(),
  scss: () => css(),
};

function extractLowerExtension(filePath: string): string {
  const base = filePath.split("/").pop() ?? "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx + 1).toLowerCase();
}

export function resolveCodeMirrorLanguage(filePath: string): Extension {
  const ext = extractLowerExtension(filePath);
  const factory = EXTENSION_LANG_FACTORIES[ext];
  if (factory) return factory();
  return [];
}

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

export const solirSyntaxHighlight = syntaxHighlighting(defaultHighlightStyle, { fallback: true });

export const solirEditorTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--card)",
    color: "var(--foreground)",
    fontFamily: "var(--font-mono)",
    fontSize: "11.5px",
    lineHeight: "1.55",
  },
  ".cm-scroller": {
    overflow: "auto",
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
    fontSize: "10px",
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
