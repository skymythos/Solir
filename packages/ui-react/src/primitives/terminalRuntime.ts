import "@xterm/xterm/css/xterm.css";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SearchAddon, type ISearchResultChangeEvent } from "@xterm/addon-search";
import type { StaveObjectGraph } from "@solir/stave";
import { terminalLinks, terminalClipboard } from "./terminalInteraction";
import { attachTerminalKeys } from "./terminalKeys";
import type { SearchFlags } from "./findMatches";
import { terminalTheme, matchColors, watchTheme } from "./terminalTheme";

const minimumContrastRatio = 4.5;
const scrollbackLines = 10_000;

interface Callbacks {
  readonly failed: () => void;
  readonly destination: (href: string) => void;
  readonly pasteError: (failed: boolean) => void;
  readonly interrupted: () => void;
  readonly scroll: (scrolled: boolean) => void;
  readonly selection: (hasSelection: boolean) => void;
  readonly result: (value: ISearchResultChangeEvent) => void;
}

function createTerminal(links: ReturnType<typeof terminalLinks>) {
  const terminal = new Terminal({
    linkHandler: links,
    allowTransparency: true,
    allowProposedApi: true,
    cursorStyle: "bar",
    cursorBlink: true,
    fontSize: 13,
    fontFamily: '"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace',
    letterSpacing: 0,
    lineHeight: 1.2,
    scrollback: scrollbackLines,
    theme: terminalTheme(),
    minimumContrastRatio,
    disableStdin: true,
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  terminal.loadAddon(fit);
  terminal.loadAddon(search);
  terminal.loadAddon(new WebLinksAddon(links.activate, links));
  return { terminal, fit, search };
}

function searchBuffer(terminal: Terminal, search: SearchAddon) {
  let active: SearchFlags | undefined;
  function find(flags: SearchFlags, direction: number) {
    const { query, sensitive } = flags;
    if (!query) {
      if (active) terminal.clearSelection();
      search.clearDecorations();
      active = undefined;
      return;
    }
    if (active && active.sensitive !== sensitive) search.clearDecorations();
    active = flags;
    const config = {
      caseSensitive: sensitive,
      decorations: matchColors(),
      incremental: !direction,
    };
    if (direction < 0) return search.findPrevious(query, config);
    return search.findNext(query, config);
  }
  const stopTheme = watchTheme(terminal, () => {
    if (!active) return;
    search.clearDecorations();
    find(active, 0);
  });
  return { find, stopTheme };
}

function sizeSync(graph: StaveObjectGraph, id: string) {
  let pending = false;
  let last = "";
  let desired: { rows: number; cols: number } | undefined;
  async function send() {
    if (pending || !desired) return;
    pending = true;
    const size = desired;
    desired = undefined;
    try {
      await graph.dispatcher.dispatch({ kind: "pty.resize", sessionId: id, ...size });
    } finally {
      pending = false;
      void send();
    }
  }
  return (terminal: Terminal) => {
    const { rows, cols } = terminal;
    const next = rows + "x" + cols;
    if (next === last || !rows || !cols) return;
    last = next;
    desired = { rows, cols };
    void send();
  };
}

function placePrompt(
  container: HTMLElement,
  terminal: Terminal,
  graph: StaveObjectGraph,
  id: string
) {
  if (graph.getState().ptySessionsById[id]?.hasInput) return;
  const screen = container.querySelector<HTMLElement>(".xterm-screen");
  const host = container.parentElement;
  if (!host || !screen) return;
  const painted = terminal.onRender(() => {
    const session = graph.getState().ptySessionsById[id];
    if (!session?.ownerSessionId || session.hasInput) return painted.dispose();
    const rowHeight = screen.clientHeight / terminal.rows;
    const top =
      container.offsetTop +
      container.clientTop +
      8 +
      rowHeight * (terminal.buffer.active.cursorY + 2);
    host.style.setProperty("--terminal-hint-top", Math.ceil(top) + "px");
  });
  return painted;
}

function wireSession(
  terminal: Terminal,
  graph: StaveObjectGraph,
  id: string,
  callbacks: Callbacks
) {
  let replay = true;
  let active = false;
  let disposed = false;
  const input = terminal.onData((data) => {
    if (!active || replay || disposed) return;
    void graph.dispatcher
      .dispatch({ kind: "pty.writeStdin", sessionId: id, data })
      .catch(callbacks.interrupted);
  });
  const unsub = graph.subscribePtyChunks(id, (data) => terminal.write(data));
  terminal.write("", () => {
    if (disposed) return;
    replay = false;
    terminal.options.disableStdin = !active;
  });
  return {
    enable(enabled: boolean) {
      active = enabled;
      terminal.options.disableStdin = replay || !active;
    },
    dispose() {
      disposed = true;
      input.dispose();
      unsub();
    },
  };
}

export function mountTerminal(
  container: HTMLDivElement,
  graph: StaveObjectGraph,
  id: string,
  callbacks: Callbacks
) {
  const links = terminalLinks(graph, id, callbacks.destination);
  const { terminal, fit, search } = createTerminal(links);
  try {
    terminal.open(container);
  } catch {
    terminal.dispose();
    callbacks.failed();
    return;
  }
  const session = wireSession(terminal, graph, id, callbacks);
  const prompt = placePrompt(container, terminal, graph, id);
  function clear() {
    graph.clearPtyReplay(id);
    terminal.write("", () => terminal.clear());
    terminal.focus();
  }
  const clipboard = terminalClipboard(
    terminal,
    (text) => void graph.dispatcher.dispatch({ kind: "ui.copyText", text }),
    callbacks.pasteError
  );
  const stopKeys = attachTerminalKeys(terminal, {
    clipboard,
    clear,
    create: () => void graph.dispatcher.dispatch({ kind: "pty.spawn", profile: "sandboxed" }),
  });
  const { find, stopTheme } = searchBuffer(terminal, search);
  const resize = sizeSync(graph, id);
  let enabled = false;
  function fitTerminal() {
    if (!container.clientWidth || !container.clientHeight) return;
    fit.fit();
    if (enabled) resize(terminal);
  }
  let observer: ResizeObserver | undefined;
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(fitTerminal);
    observer.observe(container);
  }
  const scroll = terminal.onScroll(() =>
    callbacks.scroll(terminal.buffer.active.viewportY < terminal.buffer.active.baseY)
  );
  const selection = terminal.onSelectionChange(() => callbacks.selection(terminal.hasSelection()));
  const result = search.onDidChangeResults(callbacks.result);
  if (document.activeElement === document.body || document.activeElement?.matches('[role="tab"]'))
    terminal.focus();
  return {
    setOptions(fontSize: number, connected: boolean) {
      if (!connected) clipboard.invalidate();
      enabled = connected;
      session.enable(connected);
      terminal.options.fontSize = fontSize;
      fitTerminal();
    },
    focus: () => terminal.focus(),
    bottom: () => terminal.scrollToBottom(),
    paste: clipboard.paste,
    selected: () => terminal.getSelection(),
    selectAll: () => terminal.selectAll(),
    search: find,
    clear,
    dispose() {
      enabled = false;
      observer?.disconnect();
      clipboard.invalidate();
      stopKeys();
      prompt?.dispose();
      session.dispose();
      stopTheme();
      result.dispose();
      selection.dispose();
      scroll.dispose();
      terminal.dispose();
    },
  };
}

export type TerminalRuntime = NonNullable<ReturnType<typeof mountTerminal>>;
