import type { PrimaryTab, SettingsSection, WorkbenchTab } from "../state/store";

declare const NonEmptyTrimmedBrand: unique symbol;
export type NonEmptyTrimmedString = string & { readonly [NonEmptyTrimmedBrand]: true };

declare const NonBlankBrand: unique symbol;
export type NonBlankString = string & { readonly [NonBlankBrand]: true };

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

export function parseWorkbenchTab(raw: unknown): WorkbenchTab | null {
  if (
    raw === "files" ||
    raw === "diff" ||
    raw === "tasks" ||
    raw === "p2p" ||
    raw === "terminal" ||
    raw === "browser" ||
    raw === "threads" ||
    raw === "sidechat"
  ) {
    return raw;
  }
  return null;
}
