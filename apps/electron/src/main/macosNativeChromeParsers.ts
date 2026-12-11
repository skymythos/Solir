import type { GlassRegionRect } from "../shared/bridgeContract";

export function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseGlassRegionItem(raw: unknown): GlassRegionRect | null {
  if (!isRecord(raw)) return null;
  const { id, x, y, width, height, cornerRadius } = raw;
  if (typeof id !== "string" || id.trim().length === 0) return null;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    !isFiniteNumber(cornerRadius)
  ) {
    return null;
  }
  return {
    id: id.trim(),
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(width)),
    height: Math.max(0, Math.round(height)),
    cornerRadius: Math.max(0, Math.round(cornerRadius)),
  };
}

export function parseGlassRegions(raw: unknown): readonly GlassRegionRect[] {
  if (!Array.isArray(raw)) return [];
  const out: GlassRegionRect[] = [];
  for (const item of raw) {
    const parsed = parseGlassRegionItem(item);
    if (parsed !== null) out.push(parsed);
  }
  return out;
}
