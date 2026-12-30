import { useMemo } from "react";
import { cn } from "../../lib/utils";
import type { DiagramRenderStatus } from "./MermaidDiagram";

const MAX_SVG_CHARS = 524288;
const MAX_SVG_CACHE = 64;
const DISALLOWED_SVG_SELECTOR = "script, foreignObject, foreignobject, iframe, object, embed";
const REF_ATTR_NAMES = new Set(["href", "xlink:href", "src"]);
const svgDataUriCache = new Map<string, string | null>();

function isSafeSvgReference(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) return true;
  return /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(trimmed);
}

function shouldStripSvgAttribute(name: string, value: string): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("on")) return true;
  if (REF_ATTR_NAMES.has(lower)) return !isSafeSvgReference(value);
  if (lower === "style" && /url\s*\(\s*['"]?\s*(?!#)/i.test(value)) return true;
  return false;
}

function scrubSvgAttributes(el: Element) {
  for (const attr of Array.from(el.attributes)) {
    if (shouldStripSvgAttribute(attr.name, attr.value)) el.removeAttribute(attr.name);
  }
}

function applyIntrinsicDimensions(root: Element) {
  if (root.getAttribute("width") || root.getAttribute("height")) return;
  const parts = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/);
  if (parts.length !== 4) return;
  const width = Number(parts[2]);
  const height = Number(parts[3]);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    root.setAttribute("width", String(width));
    root.setAttribute("height", String(height));
  }
}

function sanitizeSvgRoot(root: Element): string {
  if (!root.getAttribute("xmlns")) {
    root.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  }
  for (const disallowed of Array.from(root.querySelectorAll(DISALLOWED_SVG_SELECTOR))) {
    disallowed.remove();
  }
  scrubSvgAttributes(root);
  for (const child of Array.from(root.querySelectorAll("*"))) {
    scrubSvgAttributes(child);
  }
  applyIntrinsicDimensions(root);
  const serialized = new XMLSerializer().serializeToString(root);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
}

function parseSvgToDataUri(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SVG_CHARS) return null;
  if (typeof DOMParser === "undefined" || typeof XMLSerializer === "undefined") return null;
  const parsed = new DOMParser().parseFromString(trimmed, "image/svg+xml");
  if (parsed.querySelector("parsererror")) return null;
  const root = parsed.documentElement;
  if (!root || root.nodeName.toLowerCase() !== "svg") return null;
  return sanitizeSvgRoot(root);
}

function resolveCachedSvgDataUri(raw: string): string | null {
  if (svgDataUriCache.has(raw)) {
    const existing = svgDataUriCache.get(raw) ?? null;
    svgDataUriCache.delete(raw);
    svgDataUriCache.set(raw, existing);
    return existing;
  }
  const built = parseSvgToDataUri(raw);
  svgDataUriCache.set(raw, built);
  if (svgDataUriCache.size > MAX_SVG_CACHE) {
    const oldest = svgDataUriCache.keys().next().value;
    if (oldest !== undefined) svgDataUriCache.delete(oldest);
  }
  return built;
}

export function useSvgDataUri(code: string): {
  readonly status: DiagramRenderStatus;
  readonly dataUri: string | null;
} {
  return useMemo(() => {
    const dataUri = resolveCachedSvgDataUri(code);
    if (!dataUri) return { status: "invalid", dataUri: null };
    return { status: "ready", dataUri };
  }, [code]);
}

export function SvgDiagramCanvas({
  dataUri,
  alt,
  scale = 1,
  className,
}: {
  readonly dataUri: string;
  readonly alt: string;
  readonly scale?: number;
  readonly className?: string;
}) {
  return (
    <div
      data-testid="solir-svg-diagram"
      className={cn("solir-thin-scroll flex w-full justify-center overflow-x-auto", className)}
    >
      <img
        src={dataUri}
        alt={alt}
        style={{ zoom: scale }}
        className="h-auto max-w-full shrink-0 object-contain"
      />
    </div>
  );
}
