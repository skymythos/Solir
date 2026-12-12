import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { session } from "electron";
import type {
  BrowserBridgeRequest,
  BrowserBridgeResponse,
  BrowserCookieImportResult,
  ChromeProfileSummary,
} from "../shared/bridgeContract";
import { USER_BROWSER_PARTITION } from "./browserPolicy";
import {
  deriveChromeMacKey,
  matchesDomainFilter,
  parseChromeSqliteRow,
  parsePortableCookies,
  type ChromeSqliteCookieRow,
  type NormalizedCookie,
} from "./chromeCookieParser";

const execFileAsync = promisify(execFile);

export interface BrowserCookieService {
  listChromeProfiles(): Promise<readonly ChromeProfileSummary[]>;
  importChromeCookies(profileId: string, domainFilter?: string): Promise<BrowserCookieImportResult>;
  importJsonCookies(rawPayload: string, domainFilter?: string): Promise<BrowserCookieImportResult>;
  clearCookies(): Promise<void>;
}

const COOKIE_QUERY =
  "SELECT host_key, name, value, hex(encrypted_value) AS encrypted_hex, path, expires_utc, is_secure, is_httponly, samesite FROM cookies;";

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function readOptionalTrimmed(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function resolveChromeUserDataDir(): string {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Google", "Chrome");
  }
  return path.join(home, ".config", "google-chrome");
}

function parseProfileSummary(
  chromeDir: string,
  id: string,
  rawInfo: unknown
): ChromeProfileSummary | null {
  if (!fs.existsSync(path.join(chromeDir, id, "Cookies"))) return null;
  let name = id;
  let email: string | undefined;
  if (isRecord(rawInfo)) {
    name = readOptionalTrimmed(rawInfo.name) ?? id;
    email = readOptionalTrimmed(rawInfo.user_name);
  }
  return { id, name, email };
}

function readChromeProfilesFromDisk(chromeDir: string): ChromeProfileSummary[] {
  const localStatePath = path.join(chromeDir, "Local State");
  if (!fs.existsSync(localStatePath)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(localStatePath, "utf8"));
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !isRecord(parsed.profile) || !isRecord(parsed.profile.info_cache)) {
    return [];
  }
  const profiles: ChromeProfileSummary[] = [];
  for (const [id, rawInfo] of Object.entries(parsed.profile.info_cache)) {
    const summary = parseProfileSummary(chromeDir, id, rawInfo);
    if (summary !== null) profiles.push(summary);
  }
  return profiles;
}

async function fetchMacChromeEncryptionKey(): Promise<Buffer | null> {
  if (process.platform !== "darwin") return null;
  const { stdout } = await execFileAsync("security", [
    "find-generic-password",
    "-w",
    "-s",
    "Chrome Safe Storage",
    "-a",
    "Chrome",
  ]);
  const password = stdout.trim();
  if (!password) return null;
  return deriveChromeMacKey(password);
}

function copySqliteSnapshot(sourceCookiePath: string, tmpDir: string): string {
  const dstDb = path.join(tmpDir, "Cookies");
  fs.copyFileSync(sourceCookiePath, dstDb);
  for (const suffix of ["-wal", "-shm"]) {
    const srcSidecar = `${sourceCookiePath}${suffix}`;
    if (fs.existsSync(srcSidecar)) fs.copyFileSync(srcSidecar, `${dstDb}${suffix}`);
  }
  return dstDb;
}

async function readChromeSqliteRows(sourceCookiePath: string): Promise<ChromeSqliteCookieRow[]> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "solir-chrome-cookies-"));
  fs.chmodSync(tmpDir, 0o700);
  try {
    const tmpDb = copySqliteSnapshot(sourceCookiePath, tmpDir);
    const { stdout } = await execFileAsync("sqlite3", ["-json", tmpDb, COOKIE_QUERY], {
      maxBuffer: 32 * 1024 * 1024,
    });
    const text = stdout.trim();
    if (!text) return [];
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed as ChromeSqliteCookieRow[];
    return [];
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function setOneCookie(
  userSession: Electron.Session,
  cookie: NormalizedCookie
): Promise<boolean> {
  try {
    await userSession.cookies.set({
      url: cookie.url,
      name: cookie.name,
      value: cookie.value,
      domain: cookie.domain,
      path: cookie.path,
      secure: cookie.secure,
      httpOnly: cookie.httpOnly,
      sameSite: cookie.sameSite,
      expirationDate: cookie.expirationDate,
    });
    return true;
  } catch {
    return false;
  }
}

async function writeCookiesToUserSession(
  cookies: readonly NormalizedCookie[],
  domainFilter?: string
): Promise<BrowserCookieImportResult> {
  const userSession = session.fromPartition(USER_BROWSER_PARTITION);
  let importedCount = 0;
  let skippedCount = 0;
  const domains = new Set<string>();
  for (const cookie of cookies) {
    const hostKey = cookie.domain ?? new URL(cookie.url).hostname;
    if (!matchesDomainFilter(hostKey, domainFilter)) {
      skippedCount += 1;
      continue;
    }
    const ok = await setOneCookie(userSession, cookie);
    if (!ok) {
      skippedCount += 1;
      continue;
    }
    importedCount += 1;
    domains.add(hostKey.replace(/^\.+/, ""));
  }
  return { importedCount, skippedCount, domainsCount: domains.size };
}

async function decryptChromeRows(
  rows: readonly ChromeSqliteCookieRow[]
): Promise<{ readonly cookies: NormalizedCookie[]; readonly skipped: number }> {
  let derivedKey: Buffer | null = null;
  const needsDecrypt = rows.some(
    (row) => typeof row.encrypted_hex === "string" && row.encrypted_hex.length > 0
  );
  if (needsDecrypt) derivedKey = await fetchMacChromeEncryptionKey();
  const cookies: NormalizedCookie[] = [];
  let skipped = 0;
  for (const row of rows) {
    const parsed = parseChromeSqliteRow(row, derivedKey);
    if (parsed === null) {
      skipped += 1;
      continue;
    }
    cookies.push(parsed);
  }
  return { cookies, skipped };
}

export function createElectronBrowserCookieService(): BrowserCookieService {
  const chromeDir = resolveChromeUserDataDir();
  return {
    async listChromeProfiles() {
      return readChromeProfilesFromDisk(chromeDir);
    },
    async importChromeCookies(profileId: string, domainFilter?: string) {
      const profiles = readChromeProfilesFromDisk(chromeDir);
      const matched = profiles.find((p) => p.id === profileId);
      if (!matched) throw new Error(`Unknown Chrome profile: ${profileId}`);
      const rows = await readChromeSqliteRows(path.join(chromeDir, matched.id, "Cookies"));
      const decoded = await decryptChromeRows(rows);
      const written = await writeCookiesToUserSession(decoded.cookies, domainFilter);
      return {
        importedCount: written.importedCount,
        skippedCount: written.skippedCount + decoded.skipped,
        domainsCount: written.domainsCount,
      };
    },
    async importJsonCookies(rawPayload: string, domainFilter?: string) {
      return writeCookiesToUserSession(parsePortableCookies(rawPayload), domainFilter);
    },
    async clearCookies() {
      await session.fromPartition(USER_BROWSER_PARTITION).clearStorageData({
        storages: ["cookies"],
      });
    },
  };
}

export type BrowserCookieRequest = Extract<
  BrowserBridgeRequest,
  {
    readonly op:
      | "listChromeProfiles"
      | "importChromeCookies"
      | "importJsonCookies"
      | "clearCookies";
  }
>;

export function isBrowserCookieRequest(req: BrowserBridgeRequest): req is BrowserCookieRequest {
  return (
    req.op === "listChromeProfiles" ||
    req.op === "importChromeCookies" ||
    req.op === "importJsonCookies" ||
    req.op === "clearCookies"
  );
}

export async function dispatchBrowserCookieRequest(
  service: BrowserCookieService | undefined,
  req: BrowserCookieRequest
): Promise<BrowserBridgeResponse> {
  if (!service) return { ok: false, error: "Cookie service unavailable" };
  try {
    if (req.op === "listChromeProfiles") {
      return { ok: true, profiles: await service.listChromeProfiles() };
    }
    if (req.op === "importChromeCookies") {
      return {
        ok: true,
        cookieImport: await service.importChromeCookies(req.profileId, req.domainFilter),
      };
    }
    if (req.op === "importJsonCookies") {
      return {
        ok: true,
        cookieImport: await service.importJsonCookies(req.rawPayload, req.domainFilter),
      };
    }
    await service.clearCookies();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}
