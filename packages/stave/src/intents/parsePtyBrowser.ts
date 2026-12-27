import { parseControl } from "../types/browserProfile";
import { parseBrowserStyle } from "../types/browserStyle";
import { parseLibraryEdit, parsePageAction } from "../types/browserActions";
import type { PtyProfileName } from "@solir/protocol";
import type { BrowserBoundsRect, BrowserPartitionMode } from "../types/browser";
import { parseNonEmptyTrimmed, parseOptionalNonEmptyTrimmed } from "../types/values";
import type { NonEmptyTrimmedString } from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const maximumDimension = 1000;

const DEFAULT_PTY_COLS = 80;
const DEFAULT_PTY_ROWS = 24;

function clampTerminalDim(raw: number | undefined, fallback: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  const rounded = Math.round(raw);
  if (rounded < 1) return 1;
  if (rounded > maximumDimension) return maximumDimension;
  return rounded;
}

function normalizeBoundsRect(raw: BrowserBoundsRect): BrowserBoundsRect {
  let scale = raw.scale;
  if (scale === undefined || !Number.isFinite(scale) || scale <= 0 || scale > 1) scale = undefined;
  return {
    ...(scale && { scale }),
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

export function normalizeBrowserUrl(raw: string): NonEmptyTrimmedString | null {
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
      sourceKey: intent.sourceKey,
      replaceSessionId: parseOptionalNonEmptyTrimmed(intent.replaceSessionId),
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
  const normalizedUrl = normalizeBrowserUrl(intent.url);
  if (!normalizedUrl) return { ok: false };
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

export const BROWSER_TOOL_PARSERS = {
  "browser.adjustAnnotation": (
    input: IntentByKind<"browser.adjustAnnotation">
  ): ParsedIntentResult => {
    const style = parseBrowserStyle(input.style);
    const id = parseNonEmptyTrimmed(input.id);
    if (!style || !id || typeof input.adjusting !== "boolean") return { ok: false };
    return { ok: true, intent: { kind: input.kind, id, style, adjusting: input.adjusting } };
  },
  "browser.deviceDefault": (input: IntentByKind<"browser.deviceDefault">): ParsedIntentResult => {
    if (typeof input.enabled !== "boolean") return { ok: false };
    return { ok: true, intent: input };
  },
  "browser.library": (input: IntentByKind<"browser.library">): ParsedIntentResult => {
    const edit = parseLibraryEdit(input.edit);
    if (!edit) return { ok: false };
    return { ok: true, intent: { kind: input.kind, edit } };
  },
  "browser.manage": (input: IntentByKind<"browser.manage">): ParsedIntentResult => {
    const tabId = parseNonEmptyTrimmed(input.tabId);
    const command = parseControl(input.command);
    if (!tabId || !command) return { ok: false };
    return { ok: true, intent: { kind: input.kind, tabId, command } };
  },
  "browser.pageAction": (input: IntentByKind<"browser.pageAction">): ParsedIntentResult => {
    const tabId = parseNonEmptyTrimmed(input.tabId);
    const command = parsePageAction(input.command);
    if (!tabId || !command) return { ok: false };
    return { ok: true, intent: { kind: input.kind, tabId, command } };
  },
};
