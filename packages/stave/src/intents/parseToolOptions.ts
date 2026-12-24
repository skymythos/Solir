import { DEVICE_PRESETS, DEVICE_LIMITS } from "../state/browserDevices";
import { REVIEW_SOURCES, type ToolOptions } from "../state/toolViews";

const toggle = (value: unknown) => typeof value === "boolean";
const bounded = (min: number, max: number) => (n: unknown) =>
  typeof n === "number" && Number.isFinite(n) && n >= min && n <= max;
const dimension = (min: number) => (value: unknown) =>
  Number.isInteger(value) && bounded(min, DEVICE_LIMITS.max)(value);
const label = (value: unknown) => typeof value === "string" && value.length <= 4096;
const paths = (value: unknown) =>
  Array.isArray(value) && value.length <= 10000 && value.every(label);
function isFileNote(note: unknown) {
  if (note === null) return true;
  if (!note || typeof note !== "object") return false;
  if (!("comment" in note && typeof note.comment === "string" && note.comment.length <= 8192))
    return false;
  if (!("text" in note && label(note.text))) return false;
  return Object.entries(note).every(([key, value]) => {
    if (key === "text" || key === "comment") return true;
    return (
      ["line", "endLine", "page"].includes(key) &&
      Number.isSafeInteger(value) &&
      bounded(1, 1e9)(value)
    );
  });
}
const validators: Record<keyof ToolOptions, (value: unknown) => boolean> = {
  fileNote: isFileNote,
  mode: (value) => value === "source" || value === "preview" || value === "split",
  tree: toggle,
  treeWidth: bounded(100, 600),
  treeFilter: label,
  folded: paths,
  changedOnly: toggle,
  hideGenerated: toggle,
  wrap: toggle,
  compare: toggle,
  scroll: bounded(0, 1e9),
  cursor: bounded(0, 1e9),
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
  fontSize: bounded(8, 32),
  zoom: bounded(0.1, 8),
  page: (value) => Number.isSafeInteger(value) && bounded(1, 1e6)(value),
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
