const FORBIDDEN_HOSTNAMES = new Set([
  "localhost",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
]);

const FORBIDDEN_SUFFIXES = [".localhost", ".local", ".internal"] as const;

type Ipv6Groups = readonly [number, number, number, number, number, number, number, number];

function stripTrailingDots(host: string): string {
  let end = host.length;
  while (end > 0 && host.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return host.slice(0, end);
}

export function normalizeAgentHostname(rawHostname: string): string {
  const trimmed = rawHostname.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return stripTrailingDots(trimmed);
}

function isForbiddenHostname(host: string): boolean {
  if (FORBIDDEN_HOSTNAMES.has(host)) return true;
  for (const suffix of FORBIDDEN_SUFFIXES) {
    if (host.endsWith(suffix)) return true;
  }
  return false;
}

function parseIpv4Octets(raw: string): readonly [number, number, number, number] | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const val = Number(part);
    if (val < 0 || val > 255) return null;
    nums.push(val);
  }
  return [nums[0] as number, nums[1] as number, nums[2] as number, nums[3] as number];
}

function isPrivateRfc1918(a: number, b: number): boolean {
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return a === 192 && b === 168;
}

function isRestrictedIpv4Pair(a: number, b: number): boolean {
  if (a === 0 || a === 127 || a >= 224) return true;
  if (isPrivateRfc1918(a, b)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return a === 169 && b === 254;
}

function stripIpv6Zone(host: string): string {
  const zoneIdx = host.indexOf("%");
  if (zoneIdx === -1) return host;
  return host.slice(0, zoneIdx);
}

function parseIpv6Token(token: string, allowIpv4: boolean): number[] | null {
  if (allowIpv4 && token.includes(".")) {
    const v4 = parseIpv4Octets(token);
    if (v4 === null) return null;
    return [((v4[0] << 8) | v4[1]) & 0xffff, ((v4[2] << 8) | v4[3]) & 0xffff];
  }
  if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
  return [Number.parseInt(token, 16)];
}

function parseIpv6SegmentList(part: string, allowTrailingIpv4: boolean): number[] | null {
  if (part === "") return [];
  const tokens = part.split(":");
  const out: number[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined) return null;
    const isLast = i === tokens.length - 1;
    const parsed = parseIpv6Token(token, allowTrailingIpv4 && isLast);
    if (parsed === null) return null;
    out.push(...parsed);
  }
  return out;
}

function toIpv6Tuple(groups: readonly number[]): Ipv6Groups | null {
  if (groups.length !== 8) return null;
  return [
    groups[0] as number,
    groups[1] as number,
    groups[2] as number,
    groups[3] as number,
    groups[4] as number,
    groups[5] as number,
    groups[6] as number,
    groups[7] as number,
  ];
}

function parseIpv6Groups(raw: string): Ipv6Groups | null {
  const clean = stripIpv6Zone(raw);
  if (!clean.includes(":")) return null;
  const halves = clean.split("::");
  if (halves.length > 2) return null;
  if (halves.length === 1) {
    const groups = parseIpv6SegmentList(halves[0] as string, true);
    if (groups === null) return null;
    return toIpv6Tuple(groups);
  }
  const left = parseIpv6SegmentList(halves[0] as string, false);
  const right = parseIpv6SegmentList(halves[1] as string, true);
  if (left === null || right === null) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  const zeros = Array.from({ length: missing }, () => 0);
  return toIpv6Tuple([...left, ...zeros, ...right]);
}

function hasLeadingZeros(groups: Ipv6Groups, count: number): boolean {
  for (let i = 0; i < count; i += 1) {
    if (groups[i] !== 0) return false;
  }
  return true;
}

function isIpv6SpecialPrefix(firstGroup: number): boolean {
  if ((firstGroup & 0xfe00) === 0xfc00) return true;
  if ((firstGroup & 0xffc0) === 0xfe80) return true;
  return (firstGroup & 0xff00) === 0xff00;
}

function isRestrictedIpv6(groups: Ipv6Groups): boolean {
  if (hasLeadingZeros(groups, 7) && (groups[7] === 0 || groups[7] === 1)) {
    return true;
  }
  if (hasLeadingZeros(groups, 5) && groups[5] === 0xffff) {
    return isRestrictedIpv4Pair((groups[6] >> 8) & 0xff, groups[6] & 0xff);
  }
  if (hasLeadingZeros(groups, 6)) {
    return true;
  }
  return isIpv6SpecialPrefix(groups[0]);
}

export function isRestrictedAgentHost(rawHostname: string): boolean {
  const host = normalizeAgentHostname(rawHostname);
  if (!host) return true;
  if (isForbiddenHostname(host)) return true;
  const v4 = parseIpv4Octets(host);
  if (v4 !== null) {
    return isRestrictedIpv4Pair(v4[0], v4[1]);
  }
  if (!host.includes(":")) return false;
  const v6 = parseIpv6Groups(host);
  if (v6 === null) return true;
  return isRestrictedIpv6(v6);
}
