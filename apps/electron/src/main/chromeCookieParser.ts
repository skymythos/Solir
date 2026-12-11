import crypto from "node:crypto";

export type CookieSameSite = "unspecified" | "no_restriction" | "lax" | "strict";

export interface NormalizedCookie {
  readonly url: string;
  readonly name: string;
  readonly value: string;
  readonly domain?: string;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: CookieSameSite;
  readonly expirationDate?: number;
}

export interface ChromeSqliteCookieRow {
  readonly host_key?: unknown;
  readonly name?: unknown;
  readonly value?: unknown;
  readonly encrypted_hex?: unknown;
  readonly path?: unknown;
  readonly expires_utc?: unknown;
  readonly is_secure?: unknown;
  readonly is_httponly?: unknown;
  readonly samesite?: unknown;
}

const WEBKIT_EPOCH_OFFSET_SEC = 11644473600;
const CHROME_MAC_IV = Buffer.alloc(16, 0x20);
const SAME_SITE_MAP: Readonly<Record<string, CookieSameSite>> = {
  "0": "no_restriction",
  "1": "lax",
  "2": "strict",
  none: "no_restriction",
  no_restriction: "no_restriction",
  lax: "lax",
  strict: "strict",
};

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function asString(raw: unknown, fallback = ""): string {
  if (typeof raw === "string") return raw;
  return fallback;
}

function asPositiveFinite(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  return undefined;
}

export function deriveChromeMacKey(password: string): Buffer {
  return crypto.pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

function stripHostHashPrefix(plain: Buffer, hostKey: string): Buffer {
  if (plain.length < 32) return plain;
  const expectedHash = crypto.createHash("sha256").update(hostKey).digest();
  if (Buffer.compare(plain.subarray(0, 32), expectedHash) === 0) {
    return plain.subarray(32);
  }
  return plain;
}

export function decryptChromeMacCookie(
  encryptedHex: string,
  hostKey: string,
  derivedKey: Buffer
): string | null {
  const raw = Buffer.from(encryptedHex, "hex");
  if (raw.length <= 3) return null;
  const prefix = raw.subarray(0, 3).toString("ascii");
  if (prefix !== "v10" && prefix !== "v11") return null;
  try {
    const decipher = crypto.createDecipheriv("aes-128-cbc", derivedKey, CHROME_MAC_IV);
    const decrypted = Buffer.concat([decipher.update(raw.subarray(3)), decipher.final()]);
    return stripHostHashPrefix(decrypted, hostKey).toString("utf8");
  } catch {
    return null;
  }
}

export function matchesDomainFilter(hostKey: string, rawFilter?: string): boolean {
  if (!rawFilter || !rawFilter.trim()) return true;
  const normalizedHost = hostKey.trim().toLowerCase().replace(/^\.+/, "");
  const filters = rawFilter
    .split(/[\s,;]+/)
    .map((item) => item.trim().toLowerCase().replace(/^\.+/, ""))
    .filter((item) => item.length > 0);
  if (filters.length === 0) return true;
  for (const filter of filters) {
    if (normalizedHost === filter || normalizedHost.endsWith(`.${filter}`)) return true;
  }
  return false;
}

function normalizeSameSite(raw: unknown): CookieSameSite {
  const key = String(raw ?? "")
    .trim()
    .toLowerCase();
  return SAME_SITE_MAP[key] ?? "unspecified";
}

function resolveCookiePath(name: string, rawPath: string): string {
  if (name.startsWith("__Host-")) return "/";
  const base = rawPath || "/";
  if (base.startsWith("/")) return base;
  return `/${base}`;
}

function resolveCookieDomain(name: string, hostKey: string): string | undefined {
  if (name.startsWith("__Host-") || !hostKey.startsWith(".")) return undefined;
  return hostKey.trim();
}

function resolveCookieProtocol(requiresSecure: boolean): string {
  if (requiresSecure) return "https";
  return "http";
}

function buildNormalizedCookie(input: {
  readonly hostKey: string;
  readonly name: string;
  readonly value: string;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: CookieSameSite;
  readonly expirationDate?: number;
}): NormalizedCookie | null {
  const cleanHost = input.hostKey.trim().replace(/^\.+/, "");
  if (!cleanHost || !input.name) return null;
  if (input.expirationDate !== undefined && input.expirationDate <= Math.floor(Date.now() / 1000)) {
    return null;
  }
  const requiresSecure =
    input.secure ||
    input.sameSite === "no_restriction" ||
    input.name.startsWith("__Secure-") ||
    input.name.startsWith("__Host-");
  const safePath = resolveCookiePath(input.name, input.path);
  return {
    url: `${resolveCookieProtocol(requiresSecure)}://${cleanHost}${safePath}`,
    name: input.name,
    value: input.value,
    domain: resolveCookieDomain(input.name, input.hostKey),
    path: safePath,
    secure: requiresSecure,
    httpOnly: input.httpOnly,
    sameSite: input.sameSite,
    expirationDate: input.expirationDate,
  };
}

function webkitMicrosToUnixSec(raw: unknown): number | undefined {
  const num = asPositiveFinite(raw);
  if (num === undefined) return undefined;
  const unixSec = Math.floor(num / 1_000_000) - WEBKIT_EPOCH_OFFSET_SEC;
  if (unixSec <= 0) return undefined;
  return unixSec;
}

export function parseChromeSqliteRow(
  row: ChromeSqliteCookieRow,
  derivedKey: Buffer | null
): NormalizedCookie | null {
  if (typeof row.host_key !== "string" || typeof row.name !== "string") return null;
  let value = asString(row.value);
  const hex = asString(row.encrypted_hex);
  if (value.length === 0 && hex.length > 0 && derivedKey !== null) {
    const decrypted = decryptChromeMacCookie(hex, row.host_key, derivedKey);
    if (decrypted === null) return null;
    value = decrypted;
  }
  return buildNormalizedCookie({
    hostKey: row.host_key,
    name: row.name,
    value,
    path: asString(row.path, "/"),
    secure: Number(row.is_secure ?? 0) === 1,
    httpOnly: Number(row.is_httponly ?? 0) === 1,
    sameSite: normalizeSameSite(row.samesite),
    expirationDate: webkitMicrosToUnixSec(row.expires_utc),
  });
}

function parseJsonCookieEntry(entry: unknown): NormalizedCookie | null {
  if (!isRecord(entry)) return null;
  return buildNormalizedCookie({
    hostKey: asString(entry.domain),
    name: asString(entry.name),
    value: asString(entry.value),
    path: asString(entry.path, "/"),
    secure: Boolean(entry.secure),
    httpOnly: Boolean(entry.httpOnly),
    sameSite: normalizeSameSite(entry.sameSite),
    expirationDate: asPositiveFinite(entry.expirationDate ?? entry.expires),
  });
}

function parseNetscapeColumns(cols: readonly string[], httpOnly: boolean): NormalizedCookie | null {
  return buildNormalizedCookie({
    hostKey: cols[0] ?? "",
    name: cols[5] ?? "",
    value: cols[6] ?? "",
    path: cols[2] ?? "/",
    secure: (cols[3] ?? "").toUpperCase() === "TRUE",
    httpOnly,
    sameSite: "unspecified",
    expirationDate: asPositiveFinite(Number(cols[4])),
  });
}

function parseNetscapeLine(rawLine: string): NormalizedCookie | null {
  const line = rawLine.trim();
  if (!line) return null;
  const httpOnly = line.startsWith("#HttpOnly_");
  if (line.startsWith("#") && !httpOnly) return null;
  let cleanLine = line;
  if (httpOnly) cleanLine = line.slice("#HttpOnly_".length);
  const cols = cleanLine.split("\t");
  if (cols.length < 7) return null;
  return parseNetscapeColumns(cols, httpOnly);
}

function extractJsonCookieList(parsed: unknown): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  if (isRecord(parsed) && Array.isArray(parsed.cookies)) return parsed.cookies;
  return [];
}

function parseJsonCookies(trimmed: string): NormalizedCookie[] {
  const out: NormalizedCookie[] = [];
  for (const item of extractJsonCookieList(JSON.parse(trimmed))) {
    const cookie = parseJsonCookieEntry(item);
    if (cookie !== null) out.push(cookie);
  }
  return out;
}

export function parsePortableCookies(rawPayload: string): NormalizedCookie[] {
  const trimmed = rawPayload.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) return parseJsonCookies(trimmed);
  const cookies: NormalizedCookie[] = [];
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const cookie = parseNetscapeLine(rawLine);
    if (cookie !== null) cookies.push(cookie);
  }
  return cookies;
}
