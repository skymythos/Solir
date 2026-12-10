import type { PtyProfileName } from "@solir/protocol";
import type { BrowserBoundsRect, BrowserPartitionMode } from "../state/store";
import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const DEFAULT_PTY_COLS = 80;
const DEFAULT_PTY_ROWS = 24;
const DEFAULT_BROWSER_URL = "https://example.com" as NonEmptyTrimmedString;

function clampTerminalDim(raw: number | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  const rounded = Math.round(raw);
  if (rounded < 1) return 1;
  if (rounded > 1000) return 1000;
  return rounded;
}

function normalizeBoundsRect(raw: BrowserBoundsRect): BrowserBoundsRect {
  return {
    x: Math.round(raw.x),
    y: Math.round(raw.y),
    width: Math.max(0, Math.round(raw.width)),
    height: Math.max(0, Math.round(raw.height)),
  };
}

function normalizeOptionalBounds(raw?: BrowserBoundsRect): BrowserBoundsRect | undefined {
  if (!raw) return undefined;
  return normalizeBoundsRect(raw);
}

function parseProfile(raw?: PtyProfileName): PtyProfileName {
  if (raw === "host_shell") return "host_shell";
  return "sandboxed";
}

function parsePartitionMode(raw?: BrowserPartitionMode): BrowserPartitionMode {
  if (raw === "sandbox_preview") return "sandbox_preview";
  return "user";
}

function normalizeBrowserUrl(raw: string): NonEmptyTrimmedString | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(trimmed)) {
    return `http://${trimmed}` as NonEmptyTrimmedString;
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/|^about:/i.test(trimmed)) {
    return trimmed as NonEmptyTrimmedString;
  }
  return `https://${trimmed}` as NonEmptyTrimmedString;
}

export function parsePtySpawn(intent: IntentByKind<"pty.spawn">): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "pty.spawn",
      profile: parseProfile(intent.profile),
      projectId: parseOptionalNonEmptyTrimmed(intent.projectId),
      cwd: parseOptionalNonEmptyTrimmed(intent.cwd),
      cols: clampTerminalDim(intent.cols, DEFAULT_PTY_COLS),
      rows: clampTerminalDim(intent.rows, DEFAULT_PTY_ROWS),
      shell: parseOptionalNonEmptyTrimmed(intent.shell),
    },
  };
}

export function parsePtyResize(intent: IntentByKind<"pty.resize">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "pty.resize",
      sessionId,
      cols: clampTerminalDim(intent.cols, DEFAULT_PTY_COLS),
      rows: clampTerminalDim(intent.rows, DEFAULT_PTY_ROWS),
    },
  };
}

export function parsePtyKill(intent: IntentByKind<"pty.kill">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId) return { ok: false };
  return { ok: true, intent: { kind: "pty.kill", sessionId } };
}

export function parsePtyWriteStdin(intent: IntentByKind<"pty.writeStdin">): ParsedIntentResult {
  const sessionId = parseNonEmptyTrimmed(intent.sessionId);
  if (!sessionId || intent.data.length === 0) return { ok: false };
  return { ok: true, intent: { kind: "pty.writeStdin", sessionId, data: intent.data } };
}

export function parseBrowserOpenTab(intent: IntentByKind<"browser.openTab">): ParsedIntentResult {
  const normalizedUrl = normalizeBrowserUrl(intent.url ?? "") ?? DEFAULT_BROWSER_URL;
  return {
    ok: true,
    intent: {
      kind: "browser.openTab",
      tabId: parseOptionalNonEmptyTrimmed(intent.tabId),
      url: normalizedUrl,
      mode: parsePartitionMode(intent.mode),
      bounds: normalizeOptionalBounds(intent.bounds),
      allowedHosts: intent.allowedHosts,
    },
  };
}

export function parseBrowserActivateTab(
  intent: IntentByKind<"browser.activateTab">
): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  if (!tabId) return { ok: false };
  return {
    ok: true,
    intent: {
      kind: "browser.activateTab",
      tabId,
      bounds: normalizeOptionalBounds(intent.bounds),
    },
  };
}

export function parseBrowserCloseTab(intent: IntentByKind<"browser.closeTab">): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  if (!tabId) return { ok: false };
  return { ok: true, intent: { kind: "browser.closeTab", tabId } };
}

export function parseBrowserNavigate(intent: IntentByKind<"browser.navigate">): ParsedIntentResult {
  const url = normalizeBrowserUrl(intent.url);
  if (!url) return { ok: false };
  let actor: "user" | "agent" = "user";
  if (intent.actor === "agent") actor = "agent";
  return {
    ok: true,
    intent: {
      kind: "browser.navigate",
      tabId: parseOptionalNonEmptyTrimmed(intent.tabId),
      url,
      actor,
      allowedHosts: intent.allowedHosts,
    },
  };
}

export function parseBrowserSetBounds(
  intent: IntentByKind<"browser.setBounds">
): ParsedIntentResult {
  return {
    ok: true,
    intent: {
      kind: "browser.setBounds",
      bounds: normalizeBoundsRect(intent.bounds),
    },
  };
}
