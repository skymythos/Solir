import type { DetailBounds } from "../shared/bridgeContract";

export type ParsedChromeEvent =
  | { readonly type: "detailBounds"; readonly bounds: DetailBounds }
  | { readonly type: "intent"; readonly intent: Record<string, unknown> };

export function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function withSafeInsets(base: DetailBounds, top: unknown, bottom: unknown): DetailBounds {
  let result = base;
  if (isFiniteNumber(top)) result = { ...result, topInset: Math.max(0, Math.round(top)) };
  if (isFiniteNumber(bottom)) result = { ...result, bottomInset: Math.max(0, Math.round(bottom)) };
  return result;
}

function parseDetailBoundsRecord(raw: Record<string, unknown>): DetailBounds | null {
  const { x, y, width, height } = raw;
  if (
    !isFiniteNumber(x) ||
    !isFiniteNumber(y) ||
    !isFiniteNumber(width) ||
    !isFiniteNumber(height)
  ) {
    return null;
  }
  return withSafeInsets(
    {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(0, Math.round(width)),
      height: Math.max(0, Math.round(height)),
    },
    raw.topInset,
    raw.bottomInset
  );
}

export function parseNativeChromeEvent(rawJson: string): ParsedChromeEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.kind !== "string" || parsed.kind.length === 0) {
    return null;
  }
  if (parsed.kind === "detail.boundsChanged") {
    const bounds = parseDetailBoundsRecord(parsed);
    if (bounds === null) return null;
    return { type: "detailBounds", bounds };
  }
  return { type: "intent", intent: parsed };
}

export function parseLayoutDetailBounds(layoutJson: string): DetailBounds | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(layoutJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.detailClipTopLeft)) return null;
  const base = parseDetailBoundsRecord(parsed.detailClipTopLeft);
  if (base === null) return null;
  if (!isRecord(parsed.detailSafeAreaInsets)) return base;
  return withSafeInsets(base, parsed.detailSafeAreaInsets.top, parsed.detailSafeAreaInsets.bottom);
}
