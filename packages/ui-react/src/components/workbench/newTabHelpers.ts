export function looksLikeUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  if (/^localhost(?::\d+)?(?:\/.*)?$/i.test(trimmed)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?(?:\/.*)?$/.test(trimmed)) return true;
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(trimmed);
}

export function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

export function extractDomainTitle(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export function resolveFileTabTitle(filePath: string | undefined, fallback: string): string {
  if (!filePath) return fallback;
  return filePath.split("/").pop() || filePath;
}

export function resolveBrowserTargetUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return "https://example.com";
  return normalizeUrlInput(rawUrl);
}
