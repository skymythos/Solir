import { activeTerminal, type StaveObjectGraph } from "@solir/stave";
import type { Terminal } from "@xterm/xterm";

const maximumUrlLength = 8192;

export function terminalHref(value: string) {
  if (value.length > maximumUrlLength || !/^https?:\/\//i.test(value)) return;
  if (value.includes("\n") || value.includes("\r") || value.includes("\t")) return;
  let url;
  try {
    url = new URL(value);
  } catch {
    return;
  }
  if (url.username || url.password) return;
  return url.href;
}

export function terminalLinks(
  graph: StaveObjectGraph,
  id: string,
  preview: (href: string) => void
) {
  function destination(text: string) {
    const state = graph.getState();
    if (
      !state.browserAvailable ||
      !state.workbenchOpen ||
      state.workbenchTab !== "terminal" ||
      activeTerminal(state)?.sessionId !== id
    )
      return;
    return terminalHref(text);
  }
  function activate(event: MouseEvent, text: string) {
    if (event.button !== 0 || event.defaultPrevented) return;
    const url = destination(text);
    if (!url) return;
    event.preventDefault();
    preview("");
    void graph.dispatcher.dispatch({ kind: "browser.openTab", url, mode: "user" });
  }
  return {
    activate,
    hover: (_event: MouseEvent, text: string) => preview(destination(text) ?? ""),
    leave: () => preview(""),
  };
}

type ClipboardTarget = Pick<Terminal, "paste" | "getSelection" | "textarea" | "options" | "focus">;

export function terminalClipboard(
  terminal: ClipboardTarget,
  copyText: (text: string) => void,
  report: (failed: boolean) => void
) {
  let latest = 0;
  function copy() {
    const text = terminal.getSelection();
    if (text) copyText(text);
  }
  async function paste() {
    if (terminal.options.disableStdin) return;
    const input = terminal.textarea;
    if (!input?.isConnected) return;
    terminal.focus();
    const ticket = ++latest;
    report(false);
    function current() {
      return (
        ticket === latest &&
        input?.isConnected &&
        document.activeElement === input &&
        !terminal.options.disableStdin
      );
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text && current()) terminal.paste(text);
    } catch {
      if (current()) report(true);
    }
  }
  return {
    copy,
    paste,
    hasSelection: () => !!terminal.getSelection(),
    invalidate: () => {
      latest += 1;
    },
  };
}
