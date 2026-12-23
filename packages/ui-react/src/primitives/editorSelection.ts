import { redoDepth, undoDepth, selectAll } from "@codemirror/commands";
import { EditorView, showTooltip } from "@codemirror/view";

export type SelectionHost = (dom: HTMLDivElement | null) => void;

export function selectionTooltip(mount?: SelectionHost) {
  if (!mount) return [];
  return [
    EditorView.theme({
      ".cm-tooltip.cm-selection-menu": { background: "transparent", border: "none", zIndex: "25" },
      "&:not(.cm-focused) .cm-selection-menu:not(:focus-within)": { visibility: "hidden" },
    }),
    showTooltip.compute(["selection"], (state) => {
      const { empty, from, to } = state.selection.main;
      if (empty) return null;
      return {
        pos: from,
        end: to,
        above: true,
        create(view) {
          const dom = view.dom.ownerDocument.createElement("div");
          dom.className = "cm-selection-menu";
          return {
            dom,
            offset: { x: 0, y: 5 },
            mount: () => mount(dom),
            destroy: () => mount(null),
          };
        },
      };
    }),
  ];
}

export function selectedSource(view: EditorView) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const start = state.doc.lineAt(from);
  const end = state.doc.lineAt(Math.max(from, to - 1));
  return {
    text: state.sliceDoc(from, to),
    line: start.number,
    endLine: end.number,
    lineText: start.text,
  };
}

function clipboardEdit(view: EditorView) {
  const { doc, selection } = view.state;
  function stale() {
    return (
      !view.dom.isConnected ||
      view.state.readOnly ||
      doc !== view.state.doc ||
      !selection.eq(view.state.selection)
    );
  }
  return async (cut: boolean) => {
    if (stale()) return;
    const clipboard = view.dom.ownerDocument.defaultView?.navigator.clipboard;
    if (!clipboard) throw new Error("Clipboard unavailable");
    let insert = "";
    if (cut)
      await clipboard.writeText(
        selection.ranges.map(({ from, to }) => doc.sliceString(from, to)).join("\n")
      );
    if (!cut) insert = await clipboard.readText();
    if (stale() || (!insert && !cut)) return;
    const change = view.state.replaceSelection(insert);
    let userEvent = "input.paste";
    if (cut) userEvent = "delete.cut";
    view.dispatch({ ...change, scrollIntoView: true, userEvent });
    view.focus();
  };
}
export function editorMenu(view: EditorView, x: number, y: number) {
  if (x || y) {
    const anchor = view.posAtCoords({ x, y });
    const { from, to } = view.state.selection.main;
    if (anchor !== null && (anchor < from || anchor > to)) view.dispatch({ selection: { anchor } });
  }
  return {
    ...selectedSource(view),
    undo: undoDepth(view.state) > 0,
    redo: redoDepth(view.state) > 0,
    clipboard: clipboardEdit(view),
    selectAll: () => {
      view.focus();
      selectAll(view);
    },
  };
}

export type EditorMenu = ReturnType<typeof editorMenu>;
