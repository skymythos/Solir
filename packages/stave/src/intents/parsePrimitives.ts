import type { NonBlankString, NonEmptyTrimmedString } from "./values";
export type { NonBlankString, NonEmptyTrimmedString } from "./values";
import type { PrimaryTab, SettingsSection } from "../state/types";
export { parseWorkbenchTab } from "../state/types";

export function parseNonEmptyTrimmed(raw: string): NonEmptyTrimmedString | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed as NonEmptyTrimmedString;
}

export function parseOptionalNonEmptyTrimmed(
  raw: string | undefined
): NonEmptyTrimmedString | undefined {
  if (raw === undefined) return undefined;
  return parseNonEmptyTrimmed(raw) ?? undefined;
}

export function parseNonBlank(raw: string): NonBlankString | null {
  if (!raw.trim()) return null;
  return raw as NonBlankString;
}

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
