import type {
  BrowserBounds,
  BrowserNavigationActor,
  BrowserTabMode,
  DetailBounds,
} from "../shared/bridgeContract";
import { isRestrictedAgentHost, normalizeAgentHostname } from "./browserSsrfPolicy";

export { isRestrictedAgentHost };

export const MAX_LIVE_BROWSER_VIEWS = 10;
export const USER_BROWSER_PARTITION = "persist:solir-browser";

export interface NavigationPolicyResult {
  readonly allowed: boolean;
  readonly normalizedUrl: string;
  readonly reason: string;
}

const ALWAYS_BLOCKED_PROTOCOLS = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "blob:",
  "chrome:",
  "chrome-extension:",
  "devtools:",
]);

export function resolvePartitionForTab(mode: BrowserTabMode, tabId: string): string {
  if (mode === "preview") {
    return `solir-preview-${tabId}`;
  }
  return USER_BROWSER_PARTITION;
}

function appendUniqueHosts(seen: Set<string>, out: string[], hosts?: readonly string[]): void {
  if (!hosts) return;
  for (const raw of hosts) {
    const trimmed = raw.trim();
    const key = normalizeAgentHostname(trimmed);
    if (key.length > 0 && !seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
}

export function mergeAllowedHosts(
  existing?: readonly string[],
  incoming?: readonly string[]
): readonly string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  appendUniqueHosts(seen, merged, existing);
  appendUniqueHosts(seen, merged, incoming);
  return merged;
}

function isHostExplicitlyAllowed(hostname: string, allowedHosts: readonly string[]): boolean {
  const cleanHost = normalizeAgentHostname(hostname);
  for (const entry of allowedHosts) {
    const cleanAllowed = normalizeAgentHostname(entry);
    if (cleanAllowed.length > 0 && cleanAllowed === cleanHost) {
      return true;
    }
  }
  return false;
}

function evaluateAgentPolicy(
  parsed: URL,
  protocol: string,
  allowedHosts: readonly string[]
): NavigationPolicyResult {
  if (protocol === "file:") {
    return { allowed: false, normalizedUrl: "", reason: "Agent file:// navigation is forbidden" };
  }
  if (protocol !== "http:" && protocol !== "https:") {
    return {
      allowed: false,
      normalizedUrl: "",
      reason: `Agent navigation only allows http/https (${protocol})`,
    };
  }
  const hostBlocked =
    isRestrictedAgentHost(parsed.hostname) &&
    !isHostExplicitlyAllowed(parsed.hostname, allowedHosts);
  if (hostBlocked) {
    return {
      allowed: false,
      normalizedUrl: "",
      reason: `Unauthorized agent private/internal host: ${parsed.hostname}`,
    };
  }
  return { allowed: true, normalizedUrl: parsed.toString(), reason: "" };
}

export function evaluateNavigationPolicy(
  rawUrl: string,
  actor: BrowserNavigationActor,
  allowedHosts: readonly string[] = []
): NavigationPolicyResult {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { allowed: false, normalizedUrl: "", reason: "Invalid URL syntax" };
  }
  const protocol = parsed.protocol.toLowerCase();
  if (ALWAYS_BLOCKED_PROTOCOLS.has(protocol)) {
    return { allowed: false, normalizedUrl: "", reason: `Blocked protocol ${protocol}` };
  }
  if (actor === "agent") {
    return evaluateAgentPolicy(parsed, protocol, allowedHosts);
  }
  if (protocol !== "http:" && protocol !== "https:" && protocol !== "about:") {
    return { allowed: false, normalizedUrl: "", reason: `Unsupported protocol ${protocol}` };
  }
  return { allowed: true, normalizedUrl: parsed.toString(), reason: "" };
}

export function resolveClampedBrowserBounds(
  rect: BrowserBounds,
  detail: DetailBounds | null
): BrowserBounds {
  if (detail === null) return rect;
  if (rect.width <= 0 || rect.height <= 0 || detail.width <= 0 || detail.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  const minX = detail.x;
  const minY = detail.y;
  const maxX = detail.x + detail.width;
  const maxY = detail.y + detail.height;
  const translatedX = detail.x + rect.x;
  const translatedY = detail.y + rect.y;
  const x = Math.max(minX, Math.min(maxX, translatedX));
  const y = Math.max(minY, Math.min(maxY, translatedY));
  const right = Math.max(x, Math.min(maxX, translatedX + rect.width));
  const bottom = Math.max(y, Math.min(maxY, translatedY + rect.height));
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(0, Math.round(right - x)),
    height: Math.max(0, Math.round(bottom - y)),
  };
}
