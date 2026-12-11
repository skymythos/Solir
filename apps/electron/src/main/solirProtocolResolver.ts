import fs from "node:fs";
import path from "node:path";

export const SOLIR_SCHEME = "solir";
export const SOLIR_APP_HOST = "app";
export const SOLIR_ENTRY_URL = "solir://app/index.html";

const MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
};

export interface ResolvedSolirAsset {
  readonly filePath: string;
  readonly mimeType: string;
}

function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function decodeSafePathSegments(rawPathname: string): string[] | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    return null;
  }
  const rawSegments = decoded.split("/").filter((seg) => seg.length > 0);
  for (const segment of rawSegments) {
    if (segment === "." || segment === ".." || segment.includes("\0")) {
      return null;
    }
  }
  return rawSegments;
}

function resolveContainedFile(rootReal: string, candidate: string): string | null {
  if (!fs.existsSync(candidate)) return null;
  const stat = fs.statSync(candidate);
  if (!stat.isFile()) return null;
  const resolvedReal = fs.realpathSync(candidate);
  if (resolvedReal === rootReal || resolvedReal.startsWith(`${rootReal}${path.sep}`)) {
    return resolvedReal;
  }
  return null;
}

function normalizeTargetSegments(segments: string[]): string[] {
  if (segments.length === 0) {
    return ["index.html"];
  }
  return segments;
}

export function resolveSolirAssetPath(
  requestUrl: string,
  assetRootDir: string
): ResolvedSolirAsset | null {
  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${SOLIR_SCHEME}:` || parsed.hostname !== SOLIR_APP_HOST) {
    return null;
  }
  if (!fs.existsSync(assetRootDir)) {
    return null;
  }
  const rootReal = fs.realpathSync(assetRootDir);
  const segments = decodeSafePathSegments(parsed.pathname);
  if (segments === null) {
    return null;
  }
  const targetSegments = normalizeTargetSegments(segments);
  const candidate = path.resolve(rootReal, ...targetSegments);
  const directMatch = resolveContainedFile(rootReal, candidate);
  if (directMatch !== null) {
    return { filePath: directMatch, mimeType: getMimeType(directMatch) };
  }
  const lastSegment = targetSegments[targetSegments.length - 1] ?? "";
  if (path.extname(lastSegment).length > 0) {
    return null;
  }
  const spaFallback = resolveContainedFile(rootReal, path.resolve(rootReal, "index.html"));
  if (spaFallback === null) {
    return null;
  }
  return { filePath: spaFallback, mimeType: getMimeType(spaFallback) };
}
