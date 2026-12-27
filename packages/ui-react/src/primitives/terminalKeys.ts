import type { TerminalSource } from "@solir/protocol";
import type { Terminal } from "@xterm/xterm";

const letterKeyPrefix = "Key";
const keyPressType = "keydown";

type TerminalTarget = Pick<Terminal, "textarea" | "input" | "attachCustomKeyEventHandler">;
type Commands = {
  readonly clipboard?: Pick<
    ReturnType<typeof import("./terminalInteraction").terminalClipboard>,
    "copy" | "paste" | "hasSelection"
  >;
  readonly clear: () => void;
  readonly create: () => void;
};
const targets = new WeakMap<Element, Commands>();
const sequences = new Map([
  ["ArrowLeft", "\x01"],
  ["ArrowUp", "\x01"],
  ["ArrowRight", "\x05"],
  ["ArrowDown", "\x05"],
  ["Backspace", "\x15"],
  ["Delete", "\x0b"],
]);

export function focusedTerminalCommand(command: "clear" | "create") {
  const focus = document.activeElement;
  const handlers = focus && targets.get(focus);
  if (!handlers) return false;
  handlers[command]();
  return true;
}

type CopyAction = "copy" | "paste";

function controlLetter(
  event: KeyboardEvent,
  platform: string,
  selected: boolean
): CopyAction | undefined {
  const { shiftKey } = event;
  let code = event.key.toUpperCase();
  if (/^[^\p{ASCII}]$/u.test(event.key)) code = event.code.slice(letterKeyPrefix.length);
  if (code === "C" && (selected || shiftKey)) return "copy";
  if (code === "V" && (shiftKey || /Win/i.test(platform))) return "paste";
}

export function terminalCopyKey(
  event: KeyboardEvent,
  platform: string,
  selected: boolean
): CopyAction | undefined {
  if (event.altKey || event.metaKey || /Mac|iPhone|iPad/i.test(platform)) return;
  const { ctrlKey, shiftKey } = event;
  if (event.key === "Insert" && ctrlKey !== shiftKey) {
    if (ctrlKey) return "copy";
    return "paste";
  }
  if (!ctrlKey) return;
  return controlLetter(event, platform, selected);
}

function clipboardKey(event: KeyboardEvent, { clipboard }: Commands) {
  if (!clipboard) return false;
  const action = terminalCopyKey(event, navigator.platform, clipboard.hasSelection());
  if (!action) return false;
  if (!event.repeat) void clipboard[action]();
  return true;
}

function accelerator(event: KeyboardEvent, terminal: TerminalTarget, commands: Commands) {
  if (event.altKey || event.ctrlKey || event.shiftKey || !event.metaKey) return false;
  const data = sequences.get(event.key);
  if (data) {
    terminal.input(data, true);
    return true;
  }
  if (event.key === "k") {
    if (!event.repeat) commands.clear();
    return true;
  }
  if (event.key !== "t") return false;
  if (!event.repeat) commands.create();
  return true;
}

export function attachTerminalKeys(terminal: TerminalTarget, commands: Commands) {
  const target = terminal.textarea;
  if (target) targets.set(target, commands);
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.defaultPrevented) return false;
    if (event.type !== keyPressType || event.isComposing) return true;
    if (event.key === "CapsLock" && /Mac/i.test(navigator.platform)) return false;
    if (!accelerator(event, terminal, commands) && !clipboardKey(event, commands)) return true;
    event.preventDefault();
    event.stopPropagation();
    return false;
  });
  return () => {
    if (target) targets.delete(target);
  };
}

export function promptChoice(event: KeyboardEvent, roots: readonly TerminalSource[]) {
  if (
    !event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.isComposing ||
    event.repeat
  )
    return;
  if (!/^Digit[1-9]$/.test(event.code)) return;
  return roots[Number(event.code.slice(-1)) - 1];
}
