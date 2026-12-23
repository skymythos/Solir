import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type ChangeSet } from "@codemirror/state";
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { cn } from "../lib/utils";
import { highlightLineField, setHighlightLineEffect, solirEditorTheme } from "./codeMirrorTheme";
import { codeLanguage, solirSyntaxHighlight } from "../lib/syntaxHighlight";

import type { FileAttribution } from "@solir/stave";
import type { SearchHit } from "./findMatches";
import {
  attachEditor,
  blameGutter,
  searchField,
  searchDecorations,
  revealPoint,
  type EditorPoint,
  type EditorPosition,
  type EditorTools,
} from "./editorTools";
import { selectionTooltip, type SelectionHost } from "./editorSelection";
import { useEditorComparison, type ComparisonOptions } from "./editorComparison";
import { useI18n } from "../i18n";
export interface EditorViewOptions extends ComparisonOptions {
  readonly selectionHost?: SelectionHost;
  readonly wrap?: boolean;
  readonly tools?: MutableRefObject<EditorTools | null>;
  readonly matches?: readonly SearchHit[];
  readonly currentMatch?: number;
  readonly blame?: readonly FileAttribution[];
  readonly initialPosition?: EditorPosition;
  readonly onLeave?: (position: EditorPosition) => void;
}

export interface CodeMirrorEditorProps extends EditorViewOptions {
  readonly filePath: string;
  readonly value: string;
  readonly readOnly?: boolean;
  readonly reveal?: EditorPoint;
  readonly highlightLine?: number | null;
  readonly onChange?: (nextValue: string, changes?: ChangeSet) => void;
  readonly onSave?: () => void;
  readonly ariaLabel?: string;
  readonly className?: string;
}

interface MountEditorArgs {
  readonly selectionHost?: SelectionHost;
  readonly parent: HTMLDivElement;
  readonly doc: string;
  readonly filePath: string;
  readonly readOnly: boolean;
  readonly display: Compartment;
  readonly langCompartment: Compartment;
  readonly readOnlyCompartment: Compartment;
  readonly syncingRef: MutableRefObject<boolean>;
  readonly onChangeRef: MutableRefObject<CodeMirrorEditorProps["onChange"]>;
  readonly onSaveRef: MutableRefObject<(() => void) | undefined>;
}

function buildReadOnlyExtension(readOnly: boolean) {
  return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

function applyHighlightLine(view: EditorView, lineNum: number | null) {
  try {
    view.dispatch({ effects: setHighlightLineEffect.of(lineNum) });
    if (lineNum !== null && lineNum >= 1 && lineNum <= view.state.doc.lines) {
      const line = view.state.doc.line(lineNum);
      view.dispatch({ effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    }
  } catch {
    return;
  }
}

function mountEditorView(args: MountEditorArgs): EditorView {
  const saveBinding = {
    key: "Mod-s",
    run: () => {
      args.onSaveRef.current?.();
      return true;
    },
  };
  const state = EditorState.create({
    doc: args.doc,
    extensions: [
      lineNumbers(),
      selectionTooltip(args.selectionHost),
      args.display.of([]),
      searchField,
      highlightActiveLineGutter(),
      highlightActiveLine(),
      history(),
      bracketMatching(),
      indentOnInput(),
      highlightSelectionMatches(),
      keymap.of([saveBinding, ...defaultKeymap, ...historyKeymap, ...searchKeymap]),
      args.langCompartment.of(codeLanguage(args.filePath) ?? []),
      args.readOnlyCompartment.of(buildReadOnlyExtension(args.readOnly)),
      solirEditorTheme,
      solirSyntaxHighlight,
      highlightLineField,
      EditorView.updateListener.of((update) => {
        if (!update.docChanged || args.syncingRef.current) return;
        args.onChangeRef.current?.(update.state.doc.toString(), update.changes);
      }),
    ],
  });
  return new EditorView({ state, parent: args.parent });
}

function useCodeMirrorLifecycle(props: CodeMirrorEditorProps) {
  const { t } = useI18n();
  const uncommitted = t("viewer.uncommitted");
  const display = useRef(new Compartment());
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(props.onChange);
  const onSaveRef = useRef(props.onSave);
  const highlightRef = useRef(props.highlightLine ?? null);
  const syncingRef = useRef(false);
  const initialRef = useRef(props);
  const [fallbackMode, setFallbackMode] = useState(false);

  useEffect(() => {
    onChangeRef.current = props.onChange;
    onSaveRef.current = props.onSave;
    highlightRef.current = props.highlightLine ?? null;
  }, [props.onChange, props.onSave, props.highlightLine]);

  useEffect(() => {
    const parent = hostRef.current;
    if (!parent || fallbackMode) return;
    let cancelled = false;
    try {
      const init = initialRef.current;
      const view = mountEditorView({
        parent,
        selectionHost: init.selectionHost,
        display: display.current,
        doc: init.value,
        filePath: init.filePath,
        readOnly: Boolean(init.readOnly),
        langCompartment: langCompartmentRef.current,
        readOnlyCompartment: readOnlyCompartmentRef.current,
        syncingRef,
        onChangeRef,
        onSaveRef,
      });
      viewRef.current = view;
      const disconnect = attachEditor(view, init);
      return () => {
        cancelled = true;
        disconnect();
        viewRef.current = null;
        view.destroy();
      };
    } catch {
      void Promise.resolve().then(() => {
        if (!cancelled) setFallbackMode(true);
      });
      return () => {
        cancelled = true;
      };
    }
  }, [fallbackMode]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.state.doc.toString() === props.value) return;
    syncingRef.current = true;
    try {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: props.value } });
    } finally {
      syncingRef.current = false;
    }
    applyHighlightLine(view, highlightRef.current);
  }, [props.value]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: [
        langCompartmentRef.current.reconfigure(codeLanguage(props.filePath) ?? []),
        readOnlyCompartmentRef.current.reconfigure(buildReadOnlyExtension(Boolean(props.readOnly))),
      ],
    });
  }, [props.filePath, props.readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!props.highlightLine && initialRef.current.initialPosition) return;
    applyHighlightLine(view, props.highlightLine ?? null);
  }, [props.highlightLine]);

  useEffect(() => {
    const view = viewRef.current;
    if (view && props.reveal) revealPoint(view, props.reveal);
  }, [props.reveal]);

  useDecorations(viewRef, display, props, uncommitted);
  useEditorComparison(viewRef, props);
  return { hostRef, fallbackMode };
}

export default function CodeMirrorEditor(props: CodeMirrorEditorProps) {
  const { hostRef, fallbackMode } = useCodeMirrorLifecycle(props);

  if (fallbackMode) {
    return (
      <textarea
        data-testid="solir-code-viewer-content"
        aria-label={props.ariaLabel}
        value={props.value}
        readOnly={props.readOnly}
        onChange={(event) => props.onChange?.(event.target.value)}
        className={cn(
          "solir-thin-scroll h-full min-h-0 w-full flex-1 resize-none border-0 bg-card p-2.5 font-mono text-[13px] leading-5 text-foreground outline-none",
          props.className
        )}
      />
    );
  }

  return (
    <div
      ref={hostRef}
      data-testid="solir-code-viewer-content"
      data-codemirror="active"
      aria-label={props.ariaLabel}
      className={cn("min-h-0 flex-1 overflow-hidden", props.className)}
    />
  );
}

function useDecorations(
  viewRef: MutableRefObject<EditorView | null>,
  display: MutableRefObject<Compartment>,
  props: EditorViewOptions,
  uncommitted: string
) {
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const extensions = [blameGutter(props.blame, uncommitted)];
    if (props.wrap !== false) extensions.push(EditorView.lineWrapping);
    view.dispatch({ effects: display.current.reconfigure(extensions) });
  }, [viewRef, display, props.wrap, props.blame, uncommitted]);
  useEffect(() => {
    const view = viewRef.current;
    if (view) searchDecorations(view, props.matches ?? [], props.currentMatch ?? 0);
  }, [viewRef, props.matches, props.currentMatch]);
}
