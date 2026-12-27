import { useState, useRef, type KeyboardEvent } from "react";

const maximumUndoSteps = 60;

type History = {
  readonly text: string;
  readonly back: readonly string[];
  readonly forward: readonly string[];
};
function remember(list: readonly string[], text: string) {
  const limit = Math.max(
    1,
    Math.min(maximumUndoSteps, Math.floor(2_000_000 / Math.max(1, text.length)))
  );
  return [...list, text].slice(-limit);
}
export function useDocumentEdits(text: string, commit: (value: string) => void) {
  const currentGroup = useRef("");
  const endGroup = () => {
    currentGroup.current = "";
  };
  const [history, setHistory] = useState<History>();
  const [failure, fail] = useState(false);
  const { back, forward } = (history?.text === text && history) || { back: [], forward: [] };
  function apply(value: string | undefined, previous: readonly string[], next: readonly string[]) {
    endGroup();
    fail(value === undefined);
    if (value === undefined || value === text) return;
    setHistory({ text: value, back: previous, forward: next });
    commit(value);
  }
  return {
    failure,
    canUndo: back.length > 0,
    canRedo: forward.length > 0,
    endGroup,
    change: (value: string | undefined, group = "") => {
      let previous = back;
      if (!group || group !== currentGroup.current || !back.length) previous = remember(back, text);
      apply(value, previous, []);
      currentGroup.current = group;
    },
    undo: () => back.length && apply(back.at(-1), back.slice(0, -1), remember(forward, text)),
    redo: () => forward.length && apply(forward.at(-1), remember(back, text), forward.slice(0, -1)),
  };
}
export type DocumentEdits = ReturnType<typeof useDocumentEdits>;

export function documentKey(e: KeyboardEvent, edits: DocumentEdits) {
  if (e.nativeEvent.isComposing || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
  e.preventDefault();
  e.stopPropagation();
  if (e.shiftKey) {
    edits.redo();
    return;
  }
  edits.undo();
}
