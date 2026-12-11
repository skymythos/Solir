import type {
  BrowserBounds,
  BrowserNavigationActor,
  BrowserTabMode,
  DetailBounds,
} from "../shared/bridgeContract";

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

const LOOPBACK_IPV6_EXACT = new Set(["::1", "::", "0:0:0:0:0:0:0:1", "0:0:0:0:0:0:0:0"]);

export function resolvePartitionForTab(mode: BrowserTabMode, tabId: string): string {
  if (mode === "preview") {
    return `solir-preview-${tabId}`;
  }
  return USER_BROWSER_PARTITION;
}

function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    return hostname.slice(1, -1).toLowerCase();
  }
  return hostname.toLowerCase();
}

function isIpv4LoopbackOrZero(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return false;
    const val = Number(part);
    if (val < 0 || val > 255) return false;
    nums.push(val);
  }
  if (nums[0] === 127 || nums[0] === 0) return true;
  return nums[0] === 169 && nums[1] === 254;
}

function isMappedIpv4HexRestricted(mapped: string): boolean {
  const hexParts = mapped.split(":");
  if (hexParts.length !== 2) return false;
  const hi = Number.parseInt(hexParts[0] ?? "", 16);
  if (!Number.isFinite(hi)) return false;
  const firstOctet = (hi >> 8) & 0xff;
  if (firstOctet === 127 || firstOctet === 0) return true;
  const secondOctet = hi & 0xff;
  return firstOctet === 169 && secondOctet === 254;
}

function isIpv6LoopbackOrZero(host: string): boolean {
  if (LOOPBACK_IPV6_EXACT.has(host) || host.startsWith("fe80:")) {
    return true;
  }
  if (!host.startsWith("::ffff:")) {
    return false;
  }
  const mapped = host.slice("::ffff:".length);
  if (isIpv4LoopbackOrZero(mapped)) {
    return true;
  }
  return isMappedIpv4HexRestricted(mapped);
}

export function isRestrictedAgentHost(rawHostname: string): boolean {
  const host = stripIpv6Brackets(rawHostname.trim());
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }
  if (isIpv4LoopbackOrZero(host)) {
    return true;
  }
  return isIpv6LoopbackOrZero(host);
}

function isHostExplicitlyAllowed(hostname: string, allowedHosts: readonly string[]): boolean {
  const cleanHost = stripIpv6Brackets(hostname.trim());
  for (const entry of allowedHosts) {
    const cleanAllowed = stripIpv6Brackets(entry.trim());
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
      reason: `Unauthorized agent loopback/link-local host: ${parsed.hostname}`,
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
