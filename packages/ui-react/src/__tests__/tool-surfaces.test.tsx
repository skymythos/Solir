import { describe, expect, it, vi } from "vite-plus/test";
import { matchColors, terminalTheme, watchTheme } from "../primitives/terminalTheme";
import { terminalHref } from "../primitives/terminalInteraction";
import {
  attachTerminalKeys,
  focusedTerminalCommand,
  terminalCopyKey,
} from "../primitives/terminalKeys";

function keyboard() {
  const textarea = document.createElement("textarea");
  document.body.append(textarea);
  textarea.focus();
  const input = vi.fn();
  const create = vi.fn();
  const clear = vi.fn();
  let listener: ((event: KeyboardEvent) => boolean) | undefined;
  const cleanup = attachTerminalKeys(
    {
      textarea,
      input,
      attachCustomKeyEventHandler(handler) {
        listener = handler;
      },
    },
    { create, clear }
  );
  const send = (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key,
      metaKey: true,
      cancelable: true,
      ...options,
    });
    if (!listener) throw new Error("Missing terminal key handler");
    const forwarded = listener(event);
    expect(event.defaultPrevented).toBe(!forwarded);
    return forwarded;
  };
  return { textarea, input, create, clear, send, cleanup };
}

describe("Terminal key ownership", () => {
  it("owns the native shortcuts only for the active terminal input", () => {
    const one = keyboard();
    const two = keyboard();
    try {
      expect(focusedTerminalCommand("clear")).toBe(true);
      expect(one.clear).not.toHaveBeenCalled();
      expect(two.clear).toHaveBeenCalledTimes(1);
      one.textarea.focus();
      expect(focusedTerminalCommand("create")).toBe(true);
      expect(one.create).toHaveBeenCalledTimes(1);
      one.cleanup();
      expect(focusedTerminalCommand("clear")).toBe(false);
      two.textarea.focus();
      two.textarea.blur();
      expect(focusedTerminalCommand("create")).toBe(false);
    } finally {
      one.cleanup();
      one.textarea.remove();
      two.cleanup();
      two.textarea.remove();
    }
  });
  it("uses readline controls for command arrows and deletion without capturing composition or Ctrl keys", () => {
    const t = keyboard();
    try {
      for (const key of ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight", "Backspace", "Delete"])
        expect(t.send(key)).toBe(false);
      expect(t.input.mock.calls.map(([key]) => key)).toEqual([
        "\x01",
        "\x01",
        "\x05",
        "\x05",
        "\x15",
        "\x0b",
      ]);
      expect(t.send("t", { isComposing: true })).toBe(true);
      expect(t.send("t", { metaKey: false, ctrlKey: true })).toBe(true);
      expect(t.send("k", { altKey: true })).toBe(true);
      expect(t.send("Delete", { shiftKey: true })).toBe(true);
      expect(t.send("c")).toBe(true);
      expect(t.send("t")).toBe(false);
      expect(t.send("t", { repeat: true })).toBe(false);
      expect(t.send("k")).toBe(false);
      expect(t.create).toHaveBeenCalledTimes(1);
      expect(t.clear).toHaveBeenCalledTimes(1);
      expect(t.input).toHaveBeenCalledTimes(6);
    } finally {
      t.cleanup();
      t.textarea.remove();
    }
  });
});

const keyEvent = (letter: string, extra: KeyboardEventInit = {}) =>
  new KeyboardEvent("keydown", { key: letter, ctrlKey: true, ...extra });

describe("Terminal interactions", () => {
  it("accepts explicit web destinations and rejects credentials and local schemes", () => {
    expect(terminalHref("HTTPS://Example.invalid/docs?id=10")).toBe(
      "https://example.invalid/docs?id=10"
    );
    expect(terminalHref("http://127.0.0.1:8123")).toBe("http://127.0.0.1:8123/");
    for (const target of [
      "http://",
      "file:///tmp/notes",
      "script:alert",
      "https://name@site.invalid",
      "https://site.\ninvalid",
      "https://:secret@site.invalid",
      "https://site.invalid/" + "a".repeat(8192),
    ])
      expect(terminalHref(target)).toBeUndefined();
  });
  it("keeps Ctrl+C available for interrupts, handles Insert and leaves native paste on Mac", () => {
    expect(terminalCopyKey(keyEvent("c"), "Linux x86_64", false)).toBeUndefined();
    expect(terminalCopyKey(keyEvent("c"), "Win32", true)).toBe("copy");
    expect(terminalCopyKey(keyEvent("c", { shiftKey: true }), "Linux", false)).toBe("copy");
    expect(terminalCopyKey(keyEvent("v"), "Linux", false)).toBeUndefined();
    expect(terminalCopyKey(keyEvent("v"), "Win32", false)).toBe("paste");
    expect(terminalCopyKey(keyEvent("v", { shiftKey: true }), "MacIntel", false)).toBeUndefined();
    expect(terminalCopyKey(keyEvent("Insert"), "Linux", false)).toBe("copy");
    expect(
      terminalCopyKey(keyEvent("Insert", { ctrlKey: false, shiftKey: true }), "Linux", false)
    ).toBe("paste");
    expect(terminalCopyKey(keyEvent("Insert", { shiftKey: true }), "Linux", false)).toBeUndefined();
    expect(terminalCopyKey(keyEvent("v", { altKey: true }), "Win32", false)).toBeUndefined();
    expect(terminalCopyKey(keyEvent("π", { code: "KeyV", shiftKey: true }), "Linux", false)).toBe(
      "paste"
    );
  });
});

it("updates terminal and search colors together and stops observing after a tab closes", async () => {
  const { dataset } = document.documentElement;
  const previous = dataset.theme;
  dataset.theme = "light";
  const screen = { options: { theme: terminalTheme() } };
  const light = screen.options.theme;
  const colors = matchColors();
  const refresh = vi.fn();
  const stop = watchTheme(screen, refresh);
  try {
    dataset.theme = "dark";
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.options.theme).toBe(terminalTheme());
    expect(screen.options.theme.background).not.toBe(light.background);
    expect(matchColors().matchBackground).not.toBe(colors.matchBackground);
    expect(matchColors().activeMatchBackground).not.toBe(colors.activeMatchBackground);
    expect(matchColors().matchBackground).toMatch(/^#[a-f0-9]{6}$/i);
    stop();
    dataset.theme = "light";
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    stop();
    if (previous === undefined) delete dataset.theme;
    else dataset.theme = previous;
  }
});
