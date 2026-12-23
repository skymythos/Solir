import type { Terminal, ITheme } from "@xterm/xterm";

const light: ITheme = {
  background: "#ffffff",
  foreground: "#202124",
  cursor: "#202124",
  selectionBackground: "#bad6fc",
  selectionForeground: "#172435",
  black: "#202124",
  brightBlack: "#68696f",
  red: "#bc352e",
  green: "#167342",
  yellow: "#956311",
  blue: "#295ec4",
  magenta: "#9a419a",
  cyan: "#087684",
  white: "#616368",
  brightRed: "#ce4037",
  brightGreen: "#138049",
  brightYellow: "#a0680b",
  brightBlue: "#2765cb",
  brightMagenta: "#a347a2",
  brightCyan: "#078491",
  brightWhite: "#424348",
};
const dark: ITheme = {
  background: "#131314",
  foreground: "#e8e8e9",
  cursor: "#f4f4f5",
  selectionBackground: "#334d70",
  selectionForeground: "#ffffff",
  black: "#37383c",
  brightBlack: "#92949a",
  red: "#ff8880",
  green: "#74ce97",
  yellow: "#edc163",
  blue: "#80afff",
  magenta: "#db92e4",
  cyan: "#6ecbd4",
  white: "#dbdcdf",
};

export function terminalTheme() {
  const root = document.documentElement;
  if (root.dataset.theme === "dark") return dark;
  if (root.dataset.theme === "light") return light;
  if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) return dark;
  return light;
}

export function watchTheme(terminal: Pick<Terminal, "options">, refresh: () => void) {
  const mode = window.matchMedia?.("(prefers-color-scheme: dark)");
  let previous = terminalTheme();
  function update() {
    const next = terminalTheme();
    if (next === previous) return;
    terminal.options.theme = next;
    previous = next;
    refresh();
  }
  const observer = new MutationObserver(update);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  mode?.addEventListener?.("change", update);
  return () => {
    observer.disconnect();
    mode?.removeEventListener?.("change", update);
  };
}

export function matchColors() {
  const activeMatchColorOverviewRuler = "#ca7803";
  let matchBackground = "#fff0bb";
  let activeMatchBackground = "#ffcd74";
  if (terminalTheme() === dark) {
    matchBackground = "#463615";
    activeMatchBackground = "#60451b";
  }
  return {
    matchBackground,
    activeMatchBackground,
    matchOverviewRuler: "#dd9f14",
    activeMatchBorder: "#cb7903",
    activeMatchColorOverviewRuler,
  };
}
