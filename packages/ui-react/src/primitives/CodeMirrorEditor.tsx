import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState } from "@codemirror/state";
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

export interface CodeMirrorEditorProps {
  readonly filePath: string;
  readonly value: string;
  readonly readOnly?: boolean;
  readonly highlightLine?: number | null;
  readonly onChange?: (nextValue: string) => void;
  readonly onSave?: () => void;
  readonly ariaLabel?: string;
  readonly className?: string;
}

interface MountEditorArgs {
  readonly parent: HTMLDivElement;
  readonly doc: string;
  readonly filePath: string;
  readonly readOnly: boolean;
  readonly langCompartment: Compartment;
  readonly readOnlyCompartment: Compartment;
  readonly syncingRef: MutableRefObject<boolean>;
  readonly onChangeRef: MutableRefObject<((nextValue: string) => void) | undefined>;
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
      EditorView.lineWrapping,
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
        args.onChangeRef.current?.(update.state.doc.toString());
      }),
    ],
  });
  return new EditorView({ state, parent: args.parent });
}

function useCodeMirrorLifecycle(props: CodeMirrorEditorProps) {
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
      applyHighlightLine(view, init.highlightLine ?? null);
      return () => {
        cancelled = true;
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
    applyHighlightLine(view, props.highlightLine ?? null);
  }, [props.highlightLine]);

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
