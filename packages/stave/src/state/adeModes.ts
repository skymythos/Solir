export type AdeModeId = "chat" | "code";

export interface AdeModeDescriptor {
  readonly id: AdeModeId;
  readonly shortcutDigit: "1" | "2";
  readonly i18nKey: "ade.modeChat" | "ade.modeCode";
}

export const ADE_MODE_REGISTRY: readonly AdeModeDescriptor[] = Object.freeze([
  { id: "chat", shortcutDigit: "1", i18nKey: "ade.modeChat" },
  { id: "code", shortcutDigit: "2", i18nKey: "ade.modeCode" },
]);

export type PinnedDestinationId =
  | "home"
  | "review"
  | "automation"
  | "agents"
  | "market"
  | "skills"
  | "mcp"
  | "settings";

export const MAX_PINNED_DESTINATIONS = 8;

export const DEFAULT_PINNED_DESTINATIONS: readonly PinnedDestinationId[] = Object.freeze([
  "home",
  "review",
  "automation",
  "agents",
  "market",
  "settings",
]);

const ALL_PINNED_DESTINATIONS: readonly PinnedDestinationId[] = Object.freeze([
  "home",
  "review",
  "automation",
  "agents",
  "market",
  "skills",
  "mcp",
  "settings",
]);

const VALID_ADE_MODES = new Set<string>(ADE_MODE_REGISTRY.map((entry) => entry.id));
const VALID_DESTINATIONS = new Set<string>(ALL_PINNED_DESTINATIONS);

export function parseAdeMode(raw: unknown): AdeModeId | null {
  if (typeof raw === "string" && VALID_ADE_MODES.has(raw)) {
    return raw as AdeModeId;
  }
  return null;
}

export function parsePinnedDestination(raw: unknown): PinnedDestinationId | null {
  if (typeof raw === "string" && VALID_DESTINATIONS.has(raw)) {
    return raw as PinnedDestinationId;
  }
  return null;
}

export function normalizePinnedDestinations(
  destinations: readonly PinnedDestinationId[]
): readonly PinnedDestinationId[] {
  const seen = new Set<PinnedDestinationId>();
  const result: PinnedDestinationId[] = [];
  for (const item of destinations) {
    if (!VALID_DESTINATIONS.has(item) || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
    if (result.length >= MAX_PINNED_DESTINATIONS) break;
  }
  return result;
}
