import { parseWorkbenchTab } from "./types";
import type { ViewStorage, ShortcutPreferences, ShortcutUse } from "./viewTypes";

const WEEK = 7 * 24 * 60 * 60 * 1000;
const MAX_CLICKS = 512;
const MAX_TOOLS = 128;

export interface ShortcutTool {
  readonly id: string;
  readonly installedAt?: number;
}

export const DEFAULT_SHORTCUTS: ShortcutPreferences = { pins: null, order: [], clicks: [] };

export function validShortcutId(id: unknown): id is string {
  if (typeof id !== "string" || id.length > 256) return false;
  return (id !== "plugin" && parseWorkbenchTab(id) !== null) || /^plugin:[^:\s]+:[^:\s]+$/.test(id);
}

function validIds(ids: unknown): ids is readonly string[] {
  return (
    Array.isArray(ids) &&
    ids.length <= MAX_TOOLS &&
    ids.every(validShortcutId) &&
    new Set(ids).size === ids.length
  );
}

export function validShortcutOrder(order: unknown, pins: unknown) {
  return validIds(order) && validIds(pins) && pins.every((id) => order.includes(id));
}

function recent(click: ShortcutUse, now: number) {
  return click.at > now - WEEK && click.at <= now;
}

function storageKey(prefs: ViewStorage) {
  return "solir.shortcuts.v1:" + prefs.windowId;
}

export function loadShortcuts(prefs?: ViewStorage, now = Date.now()): ShortcutPreferences {
  if (!prefs) return DEFAULT_SHORTCUTS;
  try {
    const raw = prefs.storage.getString(storageKey(prefs));
    if (!raw) return DEFAULT_SHORTCUTS;
    const { order, pins, clicks } = JSON.parse(raw);
    if (!validShortcutOrder(order, pins ?? []) || !Array.isArray(clicks)) return DEFAULT_SHORTCUTS;
    return {
      order,
      pins: pins ?? null,
      clicks: clicks
        .slice(-MAX_CLICKS)
        .filter((c) => validShortcutId(c?.id) && Number.isSafeInteger(c.at) && recent(c, now)),
    };
  } catch {
    return DEFAULT_SHORTCUTS;
  }
}

export function saveShortcuts(prefs: ViewStorage | undefined, value: ShortcutPreferences) {
  if (!prefs) return;
  if (value === DEFAULT_SHORTCUTS) return prefs.storage.remove(storageKey(prefs));
  prefs.storage.setString(storageKey(prefs), JSON.stringify(value));
}

export function recordShortcut(
  value: ShortcutPreferences,
  id: string,
  now = Date.now()
): ShortcutPreferences {
  const clicks = value.clicks.filter((c) => recent(c, now)).slice(1 - MAX_CLICKS);
  return { ...value, clicks: [...clicks, { id, at: now }] };
}

function priority(id: string, changes: boolean) {
  if (id === "sidechat") return 0;
  if (id === "diff" && changes) return 1;
  if (id === "diff") return 5;
  if (id === "terminal") return 2;
  if (id === "files") return 3;
  if (id === "browser") return 4;
  if (id.startsWith("plugin:")) return 4;
  return 6;
}

function recentUses(prefs: ShortcutPreferences, now: number) {
  const uses = new Map<string, number>();
  let nextExpiry = Infinity;
  if (prefs.pins !== null) return { uses, nextExpiry };
  for (const click of prefs.clicks) {
    if (!recent(click, now)) continue;
    uses.set(click.id, (uses.get(click.id) ?? 0) + 1);
    nextExpiry = Math.min(nextExpiry, click.at + WEEK);
  }
  return { uses, nextExpiry };
}

function uniqueTools<T extends ShortcutTool>(tools: readonly T[]) {
  const unique = new Map<string, T>();
  for (const tool of tools) {
    if (!unique.has(tool.id)) unique.set(tool.id, tool);
  }
  return unique;
}

export function rankShortcuts<T extends ShortcutTool>(
  tools: readonly T[],
  prefs: ShortcutPreferences,
  changes: boolean,
  now = Date.now()
) {
  const { uses, nextExpiry } = recentUses(prefs, now);
  const unique = uniqueTools(tools);
  const ranked = [...unique.values()].toSorted(
    (a, b) =>
      (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0) ||
      priority(a.id, changes) - priority(b.id, changes) ||
      Number(a.id.startsWith("plugin:")) - Number(b.id.startsWith("plugin:"))
  );
  const fresh = ranked.filter(
    (tool) =>
      tool.installedAt !== undefined && tool.installedAt <= now && tool.installedAt > now - 2 * WEEK
  );
  const newest = fresh.toSorted((a, b) => (b.installedAt ?? 0) - (a.installedAt ?? 0))[0];
  if (prefs.pins === null && newest) {
    ranked.splice(ranked.indexOf(newest), 1);
    ranked.splice(3, 0, newest);
  }
  const manual = prefs.order.flatMap((id) => unique.get(id) ?? []);
  const ordered = [...new Set([...manual, ...ranked])];
  let shortcuts = ordered.slice(0, 4);
  if (prefs.pins !== null) shortcuts = ordered.filter((t) => prefs.pins?.includes(t.id));
  const expiresAt = fresh.reduce(
    (at, tool) => Math.min(at, (tool.installedAt ?? Infinity) + 2 * WEEK),
    nextExpiry
  );
  return { ordered, shortcuts, newIds: new Set(fresh.map((t) => t.id)), expiresAt };
}

function mergeOrder(
  previous: readonly string[],
  ids: readonly string[],
  visible: ReadonlySet<string>
) {
  let index = 0;
  const merged = previous.flatMap((id) => {
    if (!visible.has(id)) return [id];
    const next = ids[index++];
    if (!next) return [];
    return [next];
  });
  return [...merged, ...ids.slice(index)].slice(0, MAX_TOOLS);
}

export function customizeShortcuts(
  value: ShortcutPreferences,
  order: readonly string[],
  pins: readonly string[]
): ShortcutPreferences {
  const visible = new Set(order);
  const merged = mergeOrder(value.order, order, visible);
  const selected = new Set([...(value.pins ?? []).filter((id) => !visible.has(id)), ...pins]);
  return { ...value, order: merged, pins: merged.filter((id) => selected.has(id)) };
}
