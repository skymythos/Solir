import type {
  AppshotModeName,
  DictationDictionaryEntry,
  UnifiedAnnotationSourceName,
} from "@solir/protocol";
import {
  parseNonEmptyTrimmed,
  parseOptionalNonEmptyTrimmed,
  type NonEmptyTrimmedString,
} from "./parsePrimitives";
import type { ParsedIntentResult } from "./parseTypes";
import type { IntentByKind } from "./types";

const DEFAULT_SSH_PORT = 22;
const DEFAULT_REMOTE_SOCKET_PATH = "~/.solir/solird.sock" as NonEmptyTrimmedString;

const ANNOTATION_SOURCE_SET: ReadonlySet<string> = new Set<UnifiedAnnotationSourceName>([
  "markdown",
  "pdf",
  "diff",
  "browser",
]);

const APPSHOT_MODE_SET: ReadonlySet<string> = new Set<AppshotModeName>([
  "screenshot",
  "ax_tree",
  "both",
]);

function parseSshPort(raw: number | undefined): number | null {
  if (raw === undefined) return DEFAULT_SSH_PORT;
  if (!Number.isInteger(raw) || raw < 1 || raw > 65535) return null;
  return raw;
}

function parseSshUpsert(intent: IntentByKind<"ssh.upsert">): ParsedIntentResult {
  const name = parseNonEmptyTrimmed(intent.name);
  const host = parseNonEmptyTrimmed(intent.host);
  const username = parseNonEmptyTrimmed(intent.username);
  if (!name || !host || !username) {
    return { ok: false, toast: "SSH host name, address, and username are required" };
  }
  const port = parseSshPort(intent.port);
  if (port === null) {
    return { ok: false, toast: "SSH port must be between 1 and 65535" };
  }
  return {
    ok: true,
    intent: {
      kind: "ssh.upsert",
      id: parseOptionalNonEmptyTrimmed(intent.id),
      name,
      host,
      port,
      username,
      identityPath: parseOptionalNonEmptyTrimmed(intent.identityPath),
      fidoResidentAuth: Boolean(intent.fidoResidentAuth),
      strictKnownHosts: intent.strictKnownHosts ?? true,
      knownHostsPath: parseOptionalNonEmptyTrimmed(intent.knownHostsPath),
      remoteSocketPath:
        parseOptionalNonEmptyTrimmed(intent.remoteSocketPath) ?? DEFAULT_REMOTE_SOCKET_PATH,
    },
  };
}

function parseSshHostId(
  kind: "ssh.delete" | "ssh.connect" | "ssh.disconnect",
  rawHostId: string
): ParsedIntentResult {
  const hostId = parseNonEmptyTrimmed(rawHostId);
  if (!hostId) return { ok: false };
  return { ok: true, intent: { kind, hostId } };
}

function parseWindowDetachTab(intent: IntentByKind<"window.detachTab">): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(intent.tabId);
  const tabKind = parseNonEmptyTrimmed(intent.tabKind);
  const title = parseNonEmptyTrimmed(intent.title);
  if (!tabId || !tabKind || !title) return { ok: false };
  return { ok: true, intent: { kind: "window.detachTab", tabId, tabKind, title } };
}

function parseWindowTabId(
  kind: "window.restoreTab" | "window.markDetachedClosed",
  rawTabId: string
): ParsedIntentResult {
  const tabId = parseNonEmptyTrimmed(rawTabId);
  if (!tabId) return { ok: false };
  return { ok: true, intent: { kind, tabId } };
}

function parseAnnotationAdd(intent: IntentByKind<"annotation.add">): ParsedIntentResult {
  const targetPath = parseNonEmptyTrimmed(intent.targetPath);
  const comment = parseNonEmptyTrimmed(intent.comment);
  if (!ANNOTATION_SOURCE_SET.has(intent.source) || !targetPath || !comment) {
    return { ok: false, toast: "Annotation target and comment are required" };
  }
  return {
    ok: true,
    intent: {
      kind: "annotation.add",
      source: intent.source,
      targetPath,
      location: intent.location.trim(),
      excerpt: intent.excerpt.trim(),
      comment,
    },
  };
}

function parseAnnotationRemove(intent: IntentByKind<"annotation.remove">): ParsedIntentResult {
  const annotationId = parseNonEmptyTrimmed(intent.annotationId);
  if (!annotationId) return { ok: false };
  return { ok: true, intent: { kind: "annotation.remove", annotationId } };
}

function parseAppshotSetMode(intent: IntentByKind<"appshot.setMode">): ParsedIntentResult {
  if (!APPSHOT_MODE_SET.has(intent.mode)) return { ok: false };
  return { ok: true, intent: { kind: "appshot.setMode", mode: intent.mode } };
}

function parseAppshotRecordCapture(
  intent: IntentByKind<"appshot.recordCapture">
): ParsedIntentResult {
  const windowTitle = parseNonEmptyTrimmed(intent.windowTitle);
  const appName = parseNonEmptyTrimmed(intent.appName);
  if (!windowTitle || !appName || !APPSHOT_MODE_SET.has(intent.mode)) {
    return { ok: false };
  }
  return {
    ok: true,
    intent: {
      kind: "appshot.recordCapture",
      windowTitle,
      appName,
      mode: intent.mode,
      screenshotDataUrl: parseOptionalNonEmptyTrimmed(intent.screenshotDataUrl),
      axTreeText: parseOptionalNonEmptyTrimmed(intent.axTreeText),
    },
  };
}

function parseDictationSetActive(intent: IntentByKind<"dictation.setActive">): ParsedIntentResult {
  return { ok: true, intent: { kind: "dictation.setActive", active: Boolean(intent.active) } };
}

function parseDictationSetDictionary(
  intent: IntentByKind<"dictation.setDictionary">
): ParsedIntentResult {
  const deduped = new Map<string, DictationDictionaryEntry>();
  for (const entry of intent.entries) {
    const spoken = parseNonEmptyTrimmed(entry.spoken);
    const replacement = parseNonEmptyTrimmed(entry.replacement);
    if (!spoken || !replacement) continue;
    deduped.set(spoken.toLowerCase(), { spoken, replacement });
  }
  return {
    ok: true,
    intent: {
      kind: "dictation.setDictionary",
      entries: Array.from(deduped.values()),
    },
  };
}

function parseDictationApplyTranscript(
  intent: IntentByKind<"dictation.applyTranscript">
): ParsedIntentResult {
  const transcript = parseNonEmptyTrimmed(intent.transcript);
  if (!transcript) return { ok: false };
  return { ok: true, intent: { kind: "dictation.applyTranscript", transcript } };
}

export const REMOTE_INTENT_PARSERS = {
  "ssh.upsert": parseSshUpsert,
  "ssh.delete": (intent: IntentByKind<"ssh.delete">) => parseSshHostId("ssh.delete", intent.hostId),
  "ssh.connect": (intent: IntentByKind<"ssh.connect">) =>
    parseSshHostId("ssh.connect", intent.hostId),
  "ssh.disconnect": (intent: IntentByKind<"ssh.disconnect">) =>
    parseSshHostId("ssh.disconnect", intent.hostId),
  "window.detachTab": parseWindowDetachTab,
  "window.restoreTab": (intent: IntentByKind<"window.restoreTab">) =>
    parseWindowTabId("window.restoreTab", intent.tabId),
  "window.markDetachedClosed": (intent: IntentByKind<"window.markDetachedClosed">) =>
    parseWindowTabId("window.markDetachedClosed", intent.tabId),
  "annotation.add": parseAnnotationAdd,
  "annotation.remove": parseAnnotationRemove,
  "appshot.setMode": parseAppshotSetMode,
  "appshot.recordCapture": parseAppshotRecordCapture,
  "dictation.setActive": parseDictationSetActive,
  "dictation.setDictionary": parseDictationSetDictionary,
  "dictation.applyTranscript": parseDictationApplyTranscript,
} as const;
