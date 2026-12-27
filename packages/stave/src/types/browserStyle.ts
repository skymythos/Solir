import { browserLimits } from "./browser";
export const FONT_FAMILIES = [
  "system-ui",
  "sans-serif",
  "serif",
  "monospace",
  "ui-rounded",
] as const;
export const FLEX_DIRECTIONS = ["row", "row-reverse", "column", "column-reverse"] as const;
export const DISTRIBUTIONS = [
  "flex-start",
  "center",
  "flex-end",
  "space-between",
  "space-around",
  "space-evenly",
] as const;
export const ALIGNMENTS = ["flex-start", "center", "flex-end", "stretch", "baseline"] as const;

export const COLOR_KEYS = ["color", "backgroundColor", "borderColor"] as const;
export const DIMENSION_KEYS = [
  "width",
  "height",
  "fontSize",
  "borderWidth",
  "borderRadius",
  "rowGap",
  "columnGap",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "marginTop",
  "marginRight",
  "marginBottom",
  "marginLeft",
] as const;
const choices = {
  fontFamily: FONT_FAMILIES,
  flexDirection: FLEX_DIRECTIONS,
  justifyContent: DISTRIBUTIONS,
  alignItems: ALIGNMENTS,
};
const keys = [
  ...COLOR_KEYS,
  ...DIMENSION_KEYS,
  "fontWeight",
  "text",
  "fontFamily",
  "flexDirection",
  "justifyContent",
  "alignItems",
] as const;
export type StyleKey = (typeof keys)[number];
export type BrowserStyle = Readonly<Partial<Record<StyleKey, string>>>;
export type StyleLength = (typeof DIMENSION_KEYS)[number];
export type StyleColor = (typeof COLOR_KEYS)[number];

function validLength(key: StyleKey, value: string) {
  if (!/^-?\d{1,4}(?:\.\d{1,2})?px$/.test(value)) return false;
  const amount = Number.parseFloat(value);
  if (amount < 0 && !key.startsWith("margin")) return false;
  return Math.abs(amount) <= browserLimits.cssPixels;
}
function validStyle(key: StyleKey, value: string) {
  if (key === "text") return value.length <= browserLimits.styleText;
  if (key === "fontWeight") return /^[1-9]00$/.test(value);
  if (Object.hasOwn(choices, key))
    return choices[key as keyof typeof choices].some((item) => item === value);
  if (COLOR_KEYS.some((item) => item === key)) return /^#[a-f\d]{6}(?:[a-f\d]{2})?$/i.test(value);
  return validLength(key, value);
}

export function parseBrowserStyle(data: unknown): BrowserStyle | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return;
  const style: Partial<Record<StyleKey, string>> = {};
  for (const [name, value] of Object.entries(data)) {
    const key = keys.find((k) => k === name);
    if (!key || typeof value !== "string" || !validStyle(key, value)) return;
    style[key] = value;
  }
  return style;
}

export function allowedChanges(basis: BrowserStyle, edit: BrowserStyle) {
  return Object.keys(edit).every((key) => Object.hasOwn(basis, key));
}
