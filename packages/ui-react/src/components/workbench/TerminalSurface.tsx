import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { useCallback } from "react";
import { useStaveGraph } from "../../primitives/StaveContext";
import type { StaveObjectGraph } from "@solir/stave";

function createXtermInstance(): { readonly terminal: Terminal; readonly fitAddon: FitAddon } {
  const terminal = new Terminal({
    cursorBlink: true,
    convertEol: true,
    fontSize: 12,
    fontFamily: "var(--font-mono), ui-monospace, Menlo, monospace",
    theme: {
      background: "#111113",
      foreground: "#f2f2f3",
      cursor: "#f4f4f5",
    },
  });
  const fitAddon = new FitAddon();
  terminal.loadAddon(fitAddon);
  terminal.loadAddon(new WebLinksAddon());
  return { terminal, fitAddon };
}

function safeFitAndResize(
  terminal: Terminal,
  fitAddon: FitAddon,
  graph: StaveObjectGraph,
  sessionId: string
): void {
  try {
    fitAddon.fit();
  } catch {
    return;
  }
  if (terminal.cols > 0 && terminal.rows > 0) {
    void graph.dispatcher.dispatch({
      kind: "pty.resize",
      sessionId,
      cols: terminal.cols,
      rows: terminal.rows,
    });
  }
}

function mountXtermSession(
  container: HTMLDivElement,
  graph: StaveObjectGraph,
  sessionId: string
): () => void {
  const { terminal, fitAddon } = createXtermInstance();
  let opened = false;
  try {
    terminal.open(container);
    opened = true;
  } catch {
    opened = false;
  }

  const dataDisposable = terminal.onData((data) => {
    void graph.dispatcher.dispatch({ kind: "pty.writeStdin", sessionId, data });
  });

  const unsubChunks = graph.subscribePtyChunks(sessionId, (bytes) => {
    if (!opened) return;
    terminal.write(bytes);
  });

  let observer: ResizeObserver | null = null;
  if (opened) {
    safeFitAndResize(terminal, fitAddon, graph, sessionId);
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => {
        safeFitAndResize(terminal, fitAddon, graph, sessionId);
      });
      observer.observe(container);
    }
  }

  return () => {
    observer?.disconnect();
    unsubChunks();
    dataDisposable.dispose();
    terminal.dispose();
  };
}

export default function TerminalSurface({ sessionId }: { sessionId: string }) {
  const graph = useStaveGraph();
  const attach = useCallback(
    (el: HTMLDivElement | null) => {
      if (el) return mountXtermSession(el, graph, sessionId);
    },
    [graph, sessionId]
  );
  return (
    <div
      ref={attach}
      data-testid="solir-xterm-container"
      className="min-h-[200px] flex-1 overflow-hidden rounded-xl border border-border bg-[#111113] p-1.5"
    />
  );
}
