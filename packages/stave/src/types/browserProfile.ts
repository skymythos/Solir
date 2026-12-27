import { isWebScheme } from "./browser";
import type {
  BrowserControl,
  BrowserProfile,
  DownloadItem,
  SiteDecision,
  SiteOverrides,
  SitePermission,
  WebExtensionItem,
} from "@solir/native-spec";

const maximumSiteLength = 2048;
const maximumProfileText = 4096;
const maximumProfileKeys = 128;
const maximumPermissions = 16;
const maximumDownloads = 86;
const maximumExtensions = 32;

export const SITE_PERMISSIONS = [
  "browse",
  "download",
  "upload",
  "camera",
  "microphone",
  "tools",
  "debug",
] as const satisfies readonly SitePermission[];
export const SITE_DECISIONS = ["ask", "allow", "block"] as const satisfies readonly SiteDecision[];
export const BROWSER_PROBLEMS = [
  "site",
  "denied",
  "extension",
  "action",
  "missing",
  "busy",
  "directory",
  "unavailable",
] as const;
export type ProfileProblem = (typeof BROWSER_PROBLEMS)[number];
export function parseSite(input: string) {
  if (!input.trim() || input.length > maximumSiteLength || /[\s*@\\?#]/.test(input)) return;
  try {
    const url = new URL(input);
    if (!isWebScheme(url.protocol) || url.pathname !== "/" || !url.hostname) return;
    return url.origin;
  } catch {
    return;
  }
}
function validID(id: unknown): id is string {
  return typeof id === "string" && /^[a-z0-9-]{1,256}$/i.test(id);
}

function permissionCommand(raw: Extract<BrowserControl, { kind: "setPermission" }>) {
  if (!SITE_PERMISSIONS.includes(raw.permission) || typeof raw.origin !== "string") return;
  if (raw.value !== "inherit" && !SITE_DECISIONS.includes(raw.value)) return;
  if (!raw.origin && raw.value !== "inherit") return raw;
  const origin = parseSite(raw.origin);
  if (origin) return { ...raw, origin };
}
export function parseControl(raw: BrowserControl): BrowserControl | undefined {
  if (!object(raw)) return;
  switch (raw.kind) {
    case "setPermission":
      return permissionCommand(raw);
    case "removeSite":
      return removeSite(raw.origin);
    case "askLocation":
      if (typeof raw.enabled === "boolean") return raw;
      return;
    case "transfer":
      return transfer(raw);
    case "extension":
      return extensionAction(raw);
    default:
      if (
        [
          "inspect",
          "chooseDirectory",
          "revealDirectory",
          "clearFinished",
          "addExtension",
          "extensionStore",
        ].includes(raw.kind)
      )
        return { kind: raw.kind };
  }
}
function transfer(raw: Extract<BrowserControl, { kind: "transfer" }>) {
  if (validID(raw.id) && ["cancel", "pause", "resume", "reveal", "remove"].includes(raw.action))
    return raw;
}
function extensionAction(raw: Extract<BrowserControl, { kind: "extension" }>) {
  if (
    validID(raw.id) &&
    ["enable", "disable", "pin", "unpin", "run", "remove"].includes(raw.action)
  )
    return raw;
}

function object(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === "object" && !Array.isArray(raw);
}
function bounded(raw: unknown): raw is string {
  return typeof raw === "string" && raw.length <= maximumProfileText;
}
function positive(raw: unknown): raw is number {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
}
function oneOf<T extends string>(values: readonly T[], raw: unknown): raw is T {
  return typeof raw === "string" && values.some((value) => value === raw);
}
function permissions(raw: unknown): raw is SiteOverrides {
  if (!object(raw)) return false;
  return Object.entries(raw).every(
    ([key, value]) => oneOf(SITE_PERMISSIONS, key) && oneOf(SITE_DECISIONS, value)
  );
}
function defaults(raw: unknown): raw is BrowserProfile["defaults"] {
  return permissions(raw) && SITE_PERMISSIONS.every((key) => !!raw[key]);
}
function sites(raw: unknown): raw is BrowserProfile["sites"] {
  return (
    object(raw) &&
    Object.keys(raw).length <= maximumProfileKeys &&
    Object.entries(raw).every(([key, row]) => parseSite(key) === key && permissions(row))
  );
}
function item(raw: unknown): raw is Record<string, unknown> {
  return object(raw) && validID(raw.id) && bounded(raw.name);
}
function download(raw: unknown): raw is DownloadItem {
  if (!item(raw) || !bounded(raw.site) || parseSite(raw.site) !== raw.site) return false;
  return (
    positive(raw.time) &&
    positive(raw.received) &&
    positive(raw.total) &&
    typeof raw.pausable === "boolean" &&
    oneOf(["choosing", "running", "paused", "cancelled", "failed", "complete"], raw.status)
  );
}
function webExtension(raw: unknown): raw is WebExtensionItem {
  if (!item(raw) || !bounded(raw.publisher) || !bounded(raw.version)) return false;
  return (
    Array.isArray(raw.permissions) &&
    raw.permissions.length <= maximumPermissions &&
    raw.permissions.every(bounded) &&
    typeof raw.enabled === "boolean" &&
    typeof raw.pinned === "boolean" &&
    typeof raw.loaded === "boolean"
  );
}
function list<T>(raw: unknown, max: number, test: (entry: unknown) => entry is T): raw is T[] {
  return Array.isArray(raw) && raw.length <= max && raw.every(test);
}
export function parseBrowserProfile(raw: Record<string, unknown>): BrowserProfile | undefined {
  const {
    revision,
    askLocation,
    directory,
    sites: overrides,
    defaults: access,
    downloads,
    extensions,
    extensionBusy,
  } = raw;
  if (
    !positive(revision) ||
    !bounded(directory) ||
    typeof askLocation !== "boolean" ||
    typeof extensionBusy !== "boolean"
  )
    return;
  if (
    !defaults(access) ||
    !sites(overrides) ||
    !list(downloads, maximumDownloads, download) ||
    !list(extensions, maximumExtensions, webExtension)
  )
    return;
  return {
    revision,
    directory,
    askLocation,
    sites: overrides,
    defaults: access,
    downloads,
    extensions,
    extensionBusy,
  };
}

function removeSite(value: string): BrowserControl | undefined {
  const origin = typeof value === "string" && parseSite(value);
  if (origin) return { kind: "removeSite", origin };
}
