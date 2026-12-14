import type { ApprovalPrompt, ApprovalRiskLevel, ThemePreference } from "@solir/native-spec";
import type { NativeContextMenuItem } from "../shared/bridgeContract";

export const ALLOWED_HOST_APPS = [
  "cursor",
  "vscode",
  "zed",
  "windsurf",
  "antigravity",
  "xcode",
  "ghostty",
  "iterm2",
  "warp",
  "terminal",
  "finder",
] as const;

export type HostAppId = (typeof ALLOWED_HOST_APPS)[number];

const ALLOWED_HOST_APP_MAP: Readonly<Record<string, HostAppId>> = {
  cursor: "cursor",
  vscode: "vscode",
  zed: "zed",
  windsurf: "windsurf",
  antigravity: "antigravity",
  xcode: "xcode",
  ghostty: "ghostty",
  iterm2: "iterm2",
  warp: "warp",
  terminal: "terminal",
  finder: "finder",
};

export type ParsedNativeCommand =
  | { readonly method: "cache.get"; readonly handle: string }
  | { readonly method: "cache.put"; readonly handle: string; readonly bytes: Uint8Array }
  | { readonly method: "cache.evict"; readonly handle: string }
  | { readonly method: "storage.getString"; readonly key: string }
  | { readonly method: "storage.setString"; readonly key: string; readonly value: string }
  | { readonly method: "storage.remove"; readonly key: string }
  | { readonly method: "hostUI.setColorScheme"; readonly pref: ThemePreference }
  | { readonly method: "hostUI.copyToClipboard"; readonly text: string }
  | { readonly method: "hostUI.notify"; readonly title: string; readonly body: string }
  | { readonly method: "link.send"; readonly frame: Uint8Array }
  | { readonly method: "link.onFrame" }
  | { readonly method: "secureStorage.hasKey"; readonly key: string }
  | { readonly method: "secureStorage.setSecret"; readonly key: string; readonly value: string }
  | { readonly method: "secureStorage.deleteSecret"; readonly key: string }
  | { readonly method: "trust.publicKey" }
  | { readonly method: "trust.authorize"; readonly prompt: ApprovalPrompt }
  | { readonly method: "file.pickDirectory" }
  | { readonly method: "file.openInHost"; readonly path: string; readonly app?: HostAppId }
  | { readonly method: "computerUse.status" }
  | { readonly method: "computerUse.setEnabled"; readonly enabled: boolean }
  | { readonly method: "computerUse.requestPermissions" };

type CommandParser = (args: Record<string, unknown>) => ParsedNativeCommand;

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function requireString(args: Record<string, unknown>, key: string): string {
  const val = args[key];
  if (typeof val !== "string") {
    throw new Error(`Expected string argument "${key}"`);
  }
  return val;
}

function requireNonEmptyString(args: Record<string, unknown>, key: string): string {
  const val = requireString(args, key).trim();
  if (!val) {
    throw new Error(`Expected non-empty string argument "${key}"`);
  }
  return val;
}

function requireBoolean(args: Record<string, unknown>, key: string): boolean {
  const val = args[key];
  if (typeof val !== "boolean") {
    throw new Error(`Expected boolean argument "${key}"`);
  }
  return val;
}

export function parseBinaryPayload(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (typeof raw === "string") return new Uint8Array(Buffer.from(raw, "base64"));
  throw new Error("Expected binary payload");
}

function parseThemePref(raw: unknown): ThemePreference {
  if (raw === "light" || raw === "dark" || raw === "system") return raw;
  return "system";
}

function parseRiskLevel(raw: unknown): ApprovalRiskLevel {
  if (raw === "critical") return "critical";
  return "high";
}

function parseOptionalHostApp(raw: unknown): HostAppId | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new Error('Expected string argument "app"');
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized.length === 0) return undefined;
  const matched = ALLOWED_HOST_APP_MAP[normalized];
  if (matched === undefined) {
    throw new Error(`Unsupported host application: ${raw}`);
  }
  return matched;
}

function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === "string") out.push(item);
  }
  return out;
}

function parseApprovalPrompt(raw: unknown): ApprovalPrompt {
  if (!isRecord(raw)) throw new Error("Invalid ApprovalPrompt object");
  let textKeyIndex = 0;
  if (typeof raw.textKeyIndex === "number" && Number.isFinite(raw.textKeyIndex)) {
    textKeyIndex = raw.textKeyIndex;
  }
  let expiresAtUnix = 0;
  if (typeof raw.expiresAtUnix === "number" && Number.isFinite(raw.expiresAtUnix)) {
    expiresAtUnix = raw.expiresAtUnix;
  }
  return {
    approvalId: requireString(raw, "approvalId"),
    challengeHash: requireNonEmptyString(raw, "challengeHash"),
    nonce: requireNonEmptyString(raw, "nonce"),
    riskLevel: parseRiskLevel(raw.riskLevel),
    textKeyIndex,
    textArgs: parseStringArray(raw.textArgs),
    targetResource: requireString(raw, "targetResource"),
    impactScope: requireString(raw, "impactScope"),
    allowRememberForProject: raw.allowRememberForProject === true,
    expiresAtUnix,
  };
}

const NATIVE_COMMAND_PARSERS: Record<string, CommandParser> = {
  "cache.get": (args) => ({ method: "cache.get", handle: requireNonEmptyString(args, "handle") }),
  "cache.put": (args) => ({
    method: "cache.put",
    handle: requireNonEmptyString(args, "handle"),
    bytes: parseBinaryPayload(args.bytes ?? args.bytesBase64),
  }),
  "cache.evict": (args) => ({
    method: "cache.evict",
    handle: requireNonEmptyString(args, "handle"),
  }),
  "storage.getString": (args) => ({
    method: "storage.getString",
    key: requireNonEmptyString(args, "key"),
  }),
  "storage.setString": (args) => ({
    method: "storage.setString",
    key: requireNonEmptyString(args, "key"),
    value: requireString(args, "value"),
  }),
  "storage.remove": (args) => ({
    method: "storage.remove",
    key: requireNonEmptyString(args, "key"),
  }),
  "hostUI.setColorScheme": (args) => ({
    method: "hostUI.setColorScheme",
    pref: parseThemePref(args.pref),
  }),
  "hostUI.copyToClipboard": (args) => ({
    method: "hostUI.copyToClipboard",
    text: requireString(args, "text"),
  }),
  "hostUI.notify": (args) => ({
    method: "hostUI.notify",
    title: requireString(args, "title"),
    body: requireString(args, "body"),
  }),
  "link.send": (args) => ({
    method: "link.send",
    frame: parseBinaryPayload(args.frame ?? args.frameBase64),
  }),
  "link.onFrame": () => ({ method: "link.onFrame" }),
  "secureStorage.hasKey": (args) => ({
    method: "secureStorage.hasKey",
    key: requireNonEmptyString(args, "key"),
  }),
  "secureStorage.setSecret": (args) => ({
    method: "secureStorage.setSecret",
    key: requireNonEmptyString(args, "key"),
    value: requireString(args, "value"),
  }),
  "secureStorage.deleteSecret": (args) => ({
    method: "secureStorage.deleteSecret",
    key: requireNonEmptyString(args, "key"),
  }),
  "trust.publicKey": () => ({ method: "trust.publicKey" }),
  "trust.authorize": (args) => ({
    method: "trust.authorize",
    prompt: parseApprovalPrompt(args.prompt),
  }),
  "file.pickDirectory": () => ({ method: "file.pickDirectory" }),
  "file.openInHost": (args) => {
    const targetPath = requireNonEmptyString(args, "path");
    const app = parseOptionalHostApp(args.app);
    if (app === undefined) {
      return { method: "file.openInHost", path: targetPath };
    }
    return { method: "file.openInHost", path: targetPath, app };
  },
  "computerUse.status": () => ({ method: "computerUse.status" }),
  "computerUse.setEnabled": (args) => ({
    method: "computerUse.setEnabled",
    enabled: requireBoolean(args, "enabled"),
  }),
  "computerUse.requestPermissions": () => ({ method: "computerUse.requestPermissions" }),
};

export function parseNativeInvokeEnvelope(raw: unknown): ParsedNativeCommand {
  if (!isRecord(raw) || typeof raw.method !== "string") {
    throw new Error("Invalid native IPC envelope");
  }
  const parser = NATIVE_COMMAND_PARSERS[raw.method];
  if (!parser) {
    throw new Error(`Unsupported native method: ${raw.method}`);
  }
  let args: Record<string, unknown> = {};
  if (isRecord(raw.args)) args = raw.args;
  return parser(args);
}

export function parseContextMenuItems(raw: unknown): NativeContextMenuItem[] {
  if (!Array.isArray(raw)) throw new Error("Invalid context menu items");
  const items: NativeContextMenuItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.id !== "string" || typeof entry.label !== "string") {
      continue;
    }
    let type: "normal" | "separator" = "normal";
    if (entry.type === "separator") type = "separator";
    items.push({ id: entry.id, label: entry.label, enabled: entry.enabled !== false, type });
  }
  return items;
}

export function parsePtySendEnvelope(raw: unknown): {
  readonly sessionId: string;
  readonly bytes: Uint8Array;
} {
  if (!isRecord(raw)) throw new Error("Invalid PTY send payload");
  return {
    sessionId: requireNonEmptyString(raw, "sessionId"),
    bytes: parseBinaryPayload(raw.bytes),
  };
}
