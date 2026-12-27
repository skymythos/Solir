import { commitWidth } from "@solir/protocol";
import { StateEffect, StateField } from "@codemirror/state";
import { redo, undo } from "@codemirror/commands";
import { Decoration, EditorView, gutter, GutterMarker } from "@codemirror/view";
import type { FileAttribution } from "@solir/stave";
import { editorMenu, selectedSource, type EditorMenu } from "./editorSelection";
import { navigateChange } from "./editorComparison";
import { expandReplacement, type SearchHit } from "./findMatches";

export type EditorPosition = { cursor: number; scroll: number };
export type EditorPoint = { line: number; character: number };

function pointAt(view: EditorView, coords?: { x: number; y: number }) {
  let pos = view.state.selection.main.from;
  if (coords) {
    const offset = view.posAtCoords(coords);
    if (offset === null) return;
    pos = offset;
  }
  const line = view.state.doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
}

function anchorRect(view: EditorView, point: EditorPoint) {
  const doc = view.state.doc;
  if (point.line >= doc.lines) return view.dom.getBoundingClientRect();
  const line = doc.line(point.line + 1);
  const box = view.coordsAtPos(Math.min(line.to, line.from + point.character));
  if (!box) return view.dom.getBoundingClientRect();
  return DOMRect.fromRect({
    x: box.left,
    y: box.top,
    width: box.right - box.left,
    height: box.bottom - box.top,
  });
}

export function revealPoint(view: EditorView, point: EditorPoint) {
  const doc = view.state.doc;
  const line = doc.line(Math.min(point.line + 1, doc.lines));
  const anchor = Math.min(line.from + point.character, line.to);
  view.dispatch({
    selection: { anchor },
    effects: EditorView.scrollIntoView(anchor, { y: "center" }),
  });
  view.focus();
}

type Range = import("../lib/draftFormatting").DraftRange;
export interface EditorTools {
  range: () => Range;
  format: (source: string, range: Range) => void;
  point: (coords?: { x: number; y: number }) => EditorPoint | undefined;
  anchorRect: (point: EditorPoint) => DOMRect;
  focus: () => void;
  selected: () => ReturnType<typeof selectedSource>;
  menu: (x: number, y: number) => EditorMenu;
  collapse: () => void;
  jump: (line: number) => void;
  navigateChange: (delta: number) => void;
  undo: () => void;
  redo: () => void;
  replace: (hits: readonly SearchHit[], value: string) => void;
}

function bindEditor(view: EditorView): EditorTools {
  return {
    range: () => ({
      text: view.state.doc.toString(),
      start: view.state.selection.main.from,
      end: view.state.selection.main.to,
    }),
    format: (source, range) => applyFormat(view, source, range),
    focus: () => view.focus(),
    point: (coords) => pointAt(view, coords),
    anchorRect: (point) => anchorRect(view, point),
    navigateChange: (delta) => navigateChange(view, delta),
    selected: () => selectedSource(view),
    menu: (x, y) => editorMenu(view, x, y),
    collapse: () => view.dispatch({ selection: { anchor: view.state.selection.main.head } }),
    jump: (line) => {
      if (!Number.isInteger(line) || line < 1 || line > view.state.doc.lines) return;
      const anchor = view.state.doc.line(line).from;
      view.dispatch({
        selection: { anchor },
        effects: EditorView.scrollIntoView(anchor, { y: "center" }),
      });
      view.focus();
    },
    undo: () => undo(view),
    redo: () => redo(view),
    replace: (hits, value) => {
      if (view.state.readOnly || !hits.length) return;
      const changes = hits.map((hit) => ({
        from: hit.from,
        to: hit.to,
        insert: expandReplacement(value, hit),
      }));
      view.dispatch({ changes, userEvent: "input.replace", scrollIntoView: true });
    },
  };
}

const updateSearch = StateEffect.define<ReturnType<typeof Decoration.set>>();
export const searchField = StateField.define<ReturnType<typeof Decoration.set>>({
  create: () => Decoration.none,
  update: (current, tr) => {
    for (const effect of tr.effects) if (effect.is(updateSearch)) return effect.value;
    return current.map(tr.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function searchDecorations(view: EditorView, hits: readonly SearchHit[], index: number) {
  const ranges = hits
    .filter((hit) => hit.to <= view.state.doc.length)
    .map((hit, i) => {
      let cls = "cm-tool-match";
      if (i === index) cls += " cm-tool-current";
      return Decoration.mark({ class: cls }).range(hit.from, hit.to);
    });
  const marks = Decoration.set(ranges, true);
  const effects = [updateSearch.of(marks)];
  const hit = hits[index];
  if (!hit || hit.to > view.state.doc.length) return view.dispatch({ effects });
  view.dispatch({ effects: [...effects, EditorView.scrollIntoView(hit.from, { y: "center" })] });
}

function lineAttribution(records: readonly FileAttribution[], line: number) {
  let low = 0,
    high = records.length - 1;
  while (low <= high) {
    const index = (low + high) >>> 1;
    const item = records[index];
    if (!item) return;
    if (line < item.start) {
      high = index - 1;
      continue;
    }
    if (line >= item.start + item.count) {
      low = index + 1;
      continue;
    }
    return item;
  }
}

class AttributionMarker extends GutterMarker {
  constructor(
    readonly details: string,
    readonly label: string
  ) {
    super();
  }
  eq(other: AttributionMarker) {
    return this.details === other.details && this.label === other.label;
  }
  toDOM() {
    const span = document.createElement("span");
    span.title = this.details;
    span.textContent = this.label;
    return span;
  }
}

function marker(item: FileAttribution, uncommitted: string) {
  if (/^0+$/.test(item.commit)) return new AttributionMarker(uncommitted, uncommitted);
  const date = new Date(item.timestamp * 1000).toLocaleDateString();
  const details = [item.author + " · " + date, item.commit, item.summary].join("\n");
  return new AttributionMarker(
    details,
    item.commit.slice(0, commitWidth.short) + " " + item.author
  );
}

export function blameGutter(records: readonly FileAttribution[] | undefined, uncommitted: string) {
  if (!records?.length) return [];
  return gutter({
    class: "cm-tool-blame",
    lineMarker(view, line) {
      const attribution = lineAttribution(records, view.state.doc.lineAt(line.from).number);
      if (!attribution) return null;
      return marker(attribution, uncommitted);
    },
  });
}

export function attachEditor(
  view: EditorView,
  init: {
    tools?: { current: EditorTools | null };
    initialPosition?: EditorPosition;
    onLeave?: (pos: EditorPosition) => void;
  }
) {
  const tools = init.tools;
  if (tools) tools.current = bindEditor(view);
  if (init.initialPosition) {
    const { cursor, scroll } = init.initialPosition;
    view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, cursor) } });
    view.scrollDOM.scrollTop = scroll;
  }
  return () => {
    if (tools) tools.current = null;
    init.onLeave?.({
      cursor: view.state.selection.main.head,
      scroll: Math.max(0, view.scrollDOM.scrollTop),
    });
  };
}

function applyFormat(view: EditorView, source: string, change: Range) {
  if (view.state.readOnly || source !== view.state.doc.toString()) return;
  const { text, start, end } = change;
  let first = 0,
    last = 0;
  const limit = Math.min(source.length, text.length);
  while (first < limit && source[first] === text[first]) first++;
  while (last < limit - first && text[text.length - last - 1] === source[source.length - last - 1])
    last++;
  view.dispatch({
    changes: {
      from: first,
      to: source.length - last,
      insert: text.slice(first, text.length - last),
    },
    selection: { anchor: start, head: end },
    userEvent: "input.format",
    scrollIntoView: true,
  });
  view.focus();
}
