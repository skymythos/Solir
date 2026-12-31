import { parseNonEmptyTrimmed, type NonEmptyTrimmedString } from "../types/values";
export type { NonBlankString, NonEmptyTrimmedString } from "../types/values";
import type { PrimaryTab, SettingsSection } from "../types/workbench";
export { parseWorkbenchTab } from "../types/workbench";

export function parsePrimaryTab(raw: unknown): PrimaryTab | null {
  if (
    raw === "chat" ||
    raw === "automation" ||
    raw === "employees" ||
    raw === "market" ||
    raw === "settings"
  ) {
    return raw;
  }
  return null;
}

const SETTINGS_SECTIONS: ReadonlySet<string> = new Set<SettingsSection>([
  "maas",
  "appearance",
  "projects",
  "navigation",
  "isolation",
  "archive",
  "audit",
  "hooks",
  "p2p",
  "connector",
]);

export function parseSettingsSection(raw: unknown): SettingsSection | null {
  if (typeof raw === "string" && SETTINGS_SECTIONS.has(raw)) {
    return raw as SettingsSection;
  }
  return null;
}

export function parseTrimmedStringList(
  raw: readonly string[] | undefined
): readonly NonEmptyTrimmedString[] {
  if (!raw) return [];
  const out: NonEmptyTrimmedString[] = [];
  for (const entry of raw) {
    const clean = parseNonEmptyTrimmed(entry);
    if (clean) out.push(clean);
  }
  return out;
}

export function uniqueIds(raw: readonly string[]): readonly NonEmptyTrimmedString[] {
  return [...new Set(parseTrimmedStringList(raw))];
}

export function positiveLimit(raw: number | undefined, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (!Number.isInteger(raw) || raw <= 0) return null;
  return raw;
}
