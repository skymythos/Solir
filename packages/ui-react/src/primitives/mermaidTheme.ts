export type MermaidColorScheme = "light" | "dark";

const DIAGRAM_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", sans-serif';

function buildMermaidTheme(p: {
  readonly darkMode: boolean;
  readonly bg: string;
  readonly nodeBg: string;
  readonly altBg: string;
  readonly clusterBg: string;
  readonly noteBg: string;
  readonly text: string;
  readonly border: string;
  readonly clusterBorder: string;
  readonly line: string;
}) {
  return {
    darkMode: p.darkMode,
    background: p.bg,
    fontFamily: DIAGRAM_FONT_FAMILY,
    fontSize: "13px",
    primaryColor: p.nodeBg,
    primaryTextColor: p.text,
    primaryBorderColor: p.border,
    secondaryColor: p.altBg,
    secondaryTextColor: p.text,
    secondaryBorderColor: p.clusterBorder,
    tertiaryColor: p.clusterBg,
    tertiaryTextColor: p.text,
    tertiaryBorderColor: p.clusterBorder,
    lineColor: p.line,
    textColor: p.text,
    mainBkg: p.nodeBg,
    nodeBorder: p.border,
    clusterBkg: p.clusterBg,
    clusterBorder: p.clusterBorder,
    titleColor: p.text,
    edgeLabelBackground: p.bg,
    actorBkg: p.nodeBg,
    actorBorder: p.border,
    actorTextColor: p.text,
    signalColor: p.text,
    noteBkgColor: p.noteBg,
    noteBorderColor: p.border,
    noteTextColor: p.text,
  };
}

export const SOLIR_MERMAID_THEMES = {
  light: buildMermaidTheme({
    darkMode: false,
    bg: "#ffffff",
    nodeBg: "#f6f6f7",
    altBg: "#f0f0f2",
    clusterBg: "#fbfbfc",
    noteBg: "#f8f7f2",
    text: "#1b1b1e",
    border: "#c8c8cd",
    clusterBorder: "#dcdce0",
    line: "#52525b",
  }),
  dark: buildMermaidTheme({
    darkMode: true,
    bg: "#212121",
    nodeBg: "#2a2a2d",
    altBg: "#262629",
    clusterBg: "#1a1a1c",
    noteBg: "#262629",
    text: "#ededed",
    border: "#4a4a50",
    clusterBorder: "#3a3a40",
    line: "#a1a1aa",
  }),
} as const;
