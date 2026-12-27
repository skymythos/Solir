import { lstatSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const MARKDOWN_ROW_RE = /^\s*\[(\d+)\]\s+(\S+)(?:\s+"([^"]*)")?(.*)$/;
const VALUE_ATTR_RE = /\bvalue="([^"]*)"/;

function selectionState(item) {
  if (typeof item.selected === "boolean") return { selected: item.selected };
  if (!["AXRadioButton", "AXTab"].includes(item.role)) return {};
  const value = String(item.value);
  if (!["0", "1"].includes(value)) return {};
  return { selected: value === "1" };
}

function parseElementObject(item) {
  const row = item.element_index;
  if (!Number.isSafeInteger(row) || row < 0) return null;
  let enabled = true;
  if (item.enabled === false) enabled = false;
  return {
    row,
    role: String(item.role ?? ""),
    label: String(item.label ?? ""),
    value: String(item.value ?? ""),
    enabled,
    ...selectionState(item),
  };
}

function parseMarkdownLine(line) {
  const match = MARKDOWN_ROW_RE.exec(line);
  if (!match) return null;
  const row = Number(match[1]);
  const role = match[2];
  const label = match[3] ?? "";
  const rest = match[4] ?? "";
  const valueMatch = VALUE_ATTR_RE.exec(rest);
  let value = "";
  if (valueMatch) value = valueMatch[1];
  const enabled = !/\bdisabled\b/i.test(rest);
  return { row, role, label, value, enabled };
}

function collectParsed(items, parser) {
  const out = [];
  for (const item of items) {
    const parsed = parser(item);
    if (parsed) out.push(parsed);
  }
  return out;
}

export function normalizeElements(view) {
  if (Array.isArray(view?.elements)) {
    return collectParsed(view.elements, parseElementObject);
  }
  const markdown = String(view?.tree_markdown ?? "");
  if (!markdown) return [];
  return collectParsed(markdown.split("\n"), parseMarkdownLine);
}

function matchesRole(elementRole, expected) {
  if (!expected) return true;
  const normalized = elementRole.toLowerCase();
  if (Array.isArray(expected)) {
    return expected.some((role) => role.toLowerCase() === normalized);
  }
  return normalized === expected.toLowerCase();
}

function matchesText(element, expected) {
  if (expected === undefined) return true;
  if (expected instanceof RegExp) {
    return expected.test(element.label) || expected.test(element.value);
  }
  const needle = String(expected).toLowerCase();
  return (
    element.label.toLowerCase().includes(needle) || element.value.toLowerCase().includes(needle)
  );
}

export function findElement(elements, matcher) {
  for (const element of elements) {
    if (!matchesRole(element.role, matcher.role)) continue;
    if (!matchesText(element, matcher.text)) continue;
    if (matcher.enabled !== false && element.enabled === false) continue;
    return element;
  }
  return null;
}

export function findAllElements(elements, matcher) {
  const out = [];
  for (const element of elements) {
    if (!matchesRole(element.role, matcher.role)) continue;
    if (!matchesText(element, matcher.text)) continue;
    if (matcher.enabled !== false && element.enabled === false) continue;
    out.push(element);
  }
  return out;
}

export function findControlAfterText(
  elements,
  headingText,
  controlRoles = ["AXCheckBox", "AXSwitch"]
) {
  const headingIndex = elements.findIndex((element) => matchesText(element, headingText));
  if (headingIndex < 0) return null;
  for (let i = headingIndex + 1; i < elements.length; i += 1) {
    const candidate = elements[i];
    if (!matchesRole(candidate.role, controlRoles)) continue;
    if (candidate.enabled === false) continue;
    return candidate;
  }
  return null;
}

export function requireElement(elements, matcher, description) {
  const found = findElement(elements, matcher);
  if (!found) {
    throw new Error("Missing accessibility element: " + description);
  }
  return found;
}

export async function pollSnapshot(win, predicate, options = {}) {
  const attempts = options.attempts ?? 20;
  const intervalMs = options.intervalMs ?? 250;
  const signal = options.signal;
  let observed = [];
  for (let i = 0; i < attempts; i += 1) {
    if (signal?.aborted) throw new Error("Snapshot polling aborted");
    const view = win.snapshot(options.screenshot, options.read);
    const elements = normalizeElements(view);
    observed = elements;
    const result = predicate(view, elements);
    if (result) return { view, elements, result };
    if (i + 1 < attempts) {
      await delay(intervalMs, undefined, { signal });
    }
  }
  throw new MissingView(options.label ?? "Timed out waiting for accessibility state", observed);
}

function controlSummary(elements) {
  return elements
    .filter((el) => !/Secure|Password|MenuBar/.test(el.role))
    .map(({ row, role, label, enabled, selected }) => ({
      row,
      role,
      label: label.slice(0, 100),
      enabled,
      selected,
    }));
}

export class MissingView extends Error {
  constructor(label, elements = []) {
    super(label);
    Object.defineProperty(this, "controls", { value: controlSummary(elements) });
  }
}

export const READ_OPTS = { max_elements: 900, tree_format: "elements", include_screenshot: false };

export function takeShot(ctx, name) {
  const outPath = join(ctx.evidenceDir, name + ".png");
  const view = ctx.win.snapshot(outPath, { ...READ_OPTS, include_screenshot: true });
  const file = lstatSync(outPath, { throwIfNoEntry: false });
  if (!file?.isFile() || !file.size) throw new Error("Missing screenshot for " + name);
  const elements = normalizeElements(view);
  writeFileSync(join(ctx.evidenceDir, name + ".ax.json"), JSON.stringify(controlSummary(elements)));
  ctx.shots.push(outPath);
  return { view, elements };
}

export function waitForView(ctx, label, ready) {
  return pollSnapshot(ctx.win, (_, elements) => ready(elements), {
    signal: ctx.signal,
    read: READ_OPTS,
    label,
  });
}

export async function waitPress(ctx, matcher, label, ready) {
  const snap = await waitForView(ctx, "Missing control: " + label, (els) =>
    findElement(els, matcher)
  );
  ctx.win.press(snap.result.row);
  if (ready) return waitForView(ctx, "Missing result: " + label, ready);
}
