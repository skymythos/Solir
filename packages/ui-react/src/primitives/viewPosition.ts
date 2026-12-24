import type { DraftRange } from "../lib/draftFormatting";
import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { useSlice, useStaveGraph } from "./StaveContext";

interface EditorSelection {
  nonce: number;
  start: number;
  end: number;
  direction: HTMLTextAreaElement["selectionDirection"];
}

interface ViewPosition {
  chat?: number;
  diff?: Map<string, { files: string; top: number }>;
  selection?: EditorSelection;
}

const windows = new WeakMap<object, Map<string, ViewPosition>>();
const capacity = 64;

export function viewPosition(owner: object, key: string): ViewPosition {
  let views = windows.get(owner);
  if (!views) {
    views = new Map();
    windows.set(owner, views);
  }
  const position = views.get(key) ?? {};
  views.delete(key);
  views.set(key, position);
  if (views.size > capacity) {
    const oldest = views.keys().next();
    if (!oldest.done) views.delete(oldest.value);
  }
  return position;
}

function focusSideEditor(editor: HTMLTextAreaElement, side: boolean) {
  if (!side) return;
  const doc = editor.ownerDocument;
  const focused = doc.activeElement;
  if (focused === doc.body || focused?.closest('[role="tab"]'))
    return editor.focus({ preventScroll: true });
  if (
    focused instanceof HTMLTextAreaElement &&
    focused.id === "solir-composer-input" &&
    !focused.value
  )
    editor.focus({ preventScroll: true });
}

export function useDraftSelection(side = false) {
  const graph = useStaveGraph();
  const key = useSlice((s) => s.sessionViewKey);
  return useCallback(
    (editor: HTMLTextAreaElement | null) => {
      if (!editor) return;
      focusSideEditor(editor, side);
      const position = viewPosition(graph, key);
      const saved = position.selection;
      const current = graph.getState();
      if (
        saved &&
        current.sessionViewKey === key &&
        current.composerDraftNonce === saved.nonce &&
        editor.value
      ) {
        editor.setSelectionRange(saved.start, saved.end, saved.direction);
        const focus = editor.ownerDocument.activeElement;
        if (
          current.capabilities.viewportClass === "wide" &&
          (focus === editor.ownerDocument.body || focus?.closest("[data-sidebar-row]"))
        )
          editor.focus({ preventScroll: true });
      }
      const remember = () => {
        const state = graph.getState();
        if (state.sessionViewKey !== key || state.composerDraft !== editor.value) return;
        position.selection = {
          nonce: state.composerDraftNonce,
          start: editor.selectionStart,
          end: editor.selectionEnd,
          direction: editor.selectionDirection,
        };
      };
      editor.addEventListener("blur", remember);
      editor.addEventListener("select", remember);
      return () => {
        editor.removeEventListener("blur", remember);
        editor.removeEventListener("select", remember);
      };
    },
    [graph, key, side]
  );
}

export function useDiffPosition(files: string, scope: string) {
  const graph = useStaveGraph();
  const key = useSlice((s) => s.sessionViewKey);
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const position = viewPosition(graph, key);
      const positions = (position.diff ??= new Map<string, { files: string; top: number }>());
      const saved = positions.get(scope);
      positions.delete(scope);
      if (saved?.files === files) positions.set(scope, saved);
      const { cancel, pending } = restoreDiff(node, positions.get(scope)?.top);
      const events = ["wheel", "touchmove", "pointerdown", "keydown"];
      for (const event of events) node.addEventListener(event, cancel);
      const remember = () => {
        if (pending()) return;
        positions.set(scope, { files, top: node.scrollTop });
        if (positions.size > capacity) positions.delete(positions.keys().next().value ?? "");
      };
      node.addEventListener("scroll", remember);
      return () => {
        remember();
        cancel();
        node.removeEventListener("scroll", remember);
        for (const event of events) node.removeEventListener(event, cancel);
      };
    },
    [graph, key, files, scope]
  );
}

function restoreDiff(node: HTMLDivElement, top: number | undefined) {
  let observer: ResizeObserver | undefined;
  const cancel = () => {
    observer?.disconnect();
    observer = undefined;
  };
  const controls = { cancel, pending: () => Boolean(observer) };
  if (!top) return controls;
  const restore = () => {
    if (node.scrollHeight - node.clientHeight < top) return;
    node.scrollTop = top;
    cancel();
  };
  if (typeof ResizeObserver === "function" && node.firstElementChild) {
    observer = new ResizeObserver(restore);
    observer.observe(node.firstElementChild);
    observer.observe(node);
  }
  restore();
  return controls;
}

export const DETACH_STICK_BOTTOM_EVENT = "solir:detach-stick-bottom";
export const REATTACH_STICK_BOTTOM_EVENT = "solir:reattach-stick-bottom";

export function observeViewport(
  node: HTMLDivElement,
  pin: () => void,
  handlers: {
    markManual: () => void;
    onWheel: (event: WheelEvent) => void;
    onScroll: () => void;
    onDetach: () => void;
    onReattach: () => void;
  }
) {
  const { markManual, onWheel, onScroll, onDetach, onReattach } = handlers;
  node.addEventListener("pointerdown", markManual);
  node.addEventListener("keydown", markManual);
  node.addEventListener("touchmove", markManual, { passive: true });
  node.addEventListener("wheel", onWheel, { passive: true });
  node.addEventListener("scroll", onScroll, { passive: true });
  node.addEventListener(DETACH_STICK_BOTTOM_EVENT, onDetach);
  node.addEventListener(REATTACH_STICK_BOTTOM_EVENT, onReattach);
  let observer: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(pin);
    observer.observe(node);
    if (node.firstElementChild) observer.observe(node.firstElementChild);
  }
  return () => {
    observer?.disconnect();
    node.removeEventListener("pointerdown", markManual);
    node.removeEventListener("keydown", markManual);
    node.removeEventListener("touchmove", markManual);
    node.removeEventListener("wheel", onWheel);
    node.removeEventListener("scroll", onScroll);
    node.removeEventListener(DETACH_STICK_BOTTOM_EVENT, onDetach);
    node.removeEventListener(REATTACH_STICK_BOTTOM_EVENT, onReattach);
  };
}

export function useDraftCaret(field: RefObject<HTMLTextAreaElement | null>) {
  const pending = useRef<DraftRange | undefined>(undefined);
  useLayoutEffect(() => {
    const change = pending.current;
    pending.current = undefined;
    const el = field.current;
    if (!el || !change || el.value !== change.text) return;
    el.focus({ preventScroll: true });
    el.setSelectionRange(change.start, change.end);
  });
  return pending;
}
