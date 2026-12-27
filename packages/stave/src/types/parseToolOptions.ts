import { DEVICE_PRESETS, DEVICE_LIMITS } from "./browserDevices";
import { reviewLimits, REVIEW_SOURCES, type ToolOptions } from "./toolOptions";

const maximumOptionLength = 4096;
const maximumOptions = 10000;
const maximumDocumentPosition = 1e9;
const maximumPage = 1e6;
const storedTreeWidth = [100, 600] as const;
const storedFontSize = [8, 32] as const;
const storedZoom = [0.1, 8] as const;

const toggle = (value: unknown) => typeof value === "boolean";
const bounded = (min: number, max: number) => (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const dimension = (min: number) => (value: unknown) =>
  Number.isInteger(value) && bounded(min, DEVICE_LIMITS.max)(value);
const label = (value: unknown) => typeof value === "string" && value.length <= maximumOptionLength;
const paths = (value: unknown) =>
  Array.isArray(value) && value.length <= maximumOptions && value.every(label);
function isFileNote(note: unknown) {
  if (note === null) return true;
  if (!note || typeof note !== "object") return false;
  if (!(
    "comment" in note &&
    typeof note.comment === "string" &&
    note.comment.length <= reviewLimits.noteChars
  ))
    return false;
  if (!("text" in note && label(note.text))) return false;
  return Object.entries(note).every(([key, value]) => {
    if (key === "text" || key === "comment") return true;
    return (
      ["line", "endLine", "page"].includes(key) &&
      Number.isSafeInteger(value) &&
      bounded(1, maximumDocumentPosition)(value)
    );
  });
}
const validators: Record<keyof ToolOptions, (value: unknown) => boolean> = {
  fileNote: isFileNote,
  mode: (value) => value === "source" || value === "preview" || value === "split",
  tree: toggle,
  treeWidth: bounded(...storedTreeWidth),
  treeFilter: label,
  folded: paths,
  changedOnly: toggle,
  hideGenerated: toggle,
  wrap: toggle,
  compare: toggle,
  scroll: bounded(0, maximumDocumentPosition),
  cursor: bounded(0, maximumDocumentPosition),
  source: (value) => value !== "turn" && REVIEW_SOURCES.some((item) => item === value),
  base: label,
  repository: (value) => typeof value === "string" && /^(?:[a-f0-9]{64}|all)?$/.test(value),
  focus: label,
  focusSeed: label,
  viewed: paths,
  collapsed: paths,
  expanded: paths,
  diffMode: (value) => value === "auto" || value === "unified" || value === "split",
  wordDiff: toggle,
  hideImports: toggle,
  ignoreWhitespace: toggle,
  fullContext: toggle,
  rich: toggle,
  fontSize: bounded(...storedFontSize),
  zoom: bounded(...storedZoom),
  page: (value) => Number.isSafeInteger(value) && bounded(1, maximumPage)(value),
  browserComposer: toggle,
  previewEnabled: toggle,
  previewRotated: toggle,
  previewPreset: (value) => DEVICE_PRESETS.some((device) => device.id === value),
  previewWidth: dimension(DEVICE_LIMITS.width),
  previewHeight: dimension(DEVICE_LIMITS.height),
};

export function parseToolOptions(value: unknown): ToolOptions | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const fields = Object.entries(value);
  if (!fields.length) return;
  for (const [key, item] of fields) {
    if (!Object.hasOwn(validators, key) || !validators[key as keyof ToolOptions](item)) return;
  }
  return Object.fromEntries(
    fields.map(([key, item]) => {
      if (key === "fileNote" && item) return [key, { ...item }];
      if (Array.isArray(item)) return [key, [...item]];
      return [key, item];
    })
  );
}
