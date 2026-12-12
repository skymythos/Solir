import type {
  AppshotModeName,
  DictationDictionaryEntry,
  UnifiedAnnotationSourceName,
} from "@solir/protocol";
import {
  failExternalField as fail,
  optBool,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { RemoteAppIntent } from "./remoteTypes";

const ANNOTATION_SOURCES: readonly UnifiedAnnotationSourceName[] = [
  "markdown",
  "pdf",
  "diff",
  "browser",
];

const APPSHOT_MODES: readonly AppshotModeName[] = ["screenshot", "ax_tree", "both"];

export type RemoteIntentKind = RemoteAppIntent["kind"];

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function parseDictionaryEntry(raw: unknown, kind: string, field: string): DictationDictionaryEntry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail(kind, field);
  }
  const obj = raw as Obj;
  if (typeof obj.spoken !== "string" || typeof obj.replacement !== "string") {
    fail(kind, field);
  }
  return { spoken: obj.spoken, replacement: obj.replacement };
}

function reqDictionaryEntries(
  o: Obj,
  field: string,
  kind: string
): readonly DictationDictionaryEntry[] {
  const v = o[field];
  if (!Array.isArray(v)) fail(kind, field);
  return v.map((item) => parseDictionaryEntry(item, kind, field));
}

export const EXTERNAL_REMOTE_PARSERS: Readonly<
  Record<RemoteIntentKind, (o: Obj) => RemoteAppIntent>
> = {
  "ssh.refresh": () => ({ kind: "ssh.refresh" }),
  "ssh.upsert": (o) => ({
    kind: "ssh.upsert",
    id: optStr(o, "id", "ssh.upsert"),
    name: reqStr(o, "name", "ssh.upsert"),
    host: reqStr(o, "host", "ssh.upsert"),
    port: optNum(o, "port", "ssh.upsert"),
    username: reqStr(o, "username", "ssh.upsert"),
    identityPath: optStr(o, "identityPath", "ssh.upsert"),
    fidoResidentAuth: optBool(o, "fidoResidentAuth", "ssh.upsert"),
    strictKnownHosts: optBool(o, "strictKnownHosts", "ssh.upsert"),
    knownHostsPath: optStr(o, "knownHostsPath", "ssh.upsert"),
    remoteSocketPath: optStr(o, "remoteSocketPath", "ssh.upsert"),
  }),
  "ssh.delete": (o) => ({
    kind: "ssh.delete",
    hostId: reqStr(o, "hostId", "ssh.delete"),
  }),
  "ssh.connect": (o) => ({
    kind: "ssh.connect",
    hostId: reqStr(o, "hostId", "ssh.connect"),
  }),
  "ssh.disconnect": (o) => ({
    kind: "ssh.disconnect",
    hostId: reqStr(o, "hostId", "ssh.disconnect"),
  }),
  "window.detachTab": (o) => ({
    kind: "window.detachTab",
    tabId: reqStr(o, "tabId", "window.detachTab"),
    tabKind: reqStr(o, "tabKind", "window.detachTab"),
    title: reqStr(o, "title", "window.detachTab"),
  }),
  "window.restoreTab": (o) => ({
    kind: "window.restoreTab",
    tabId: reqStr(o, "tabId", "window.restoreTab"),
  }),
  "window.markDetachedClosed": (o) => ({
    kind: "window.markDetachedClosed",
    tabId: reqStr(o, "tabId", "window.markDetachedClosed"),
  }),
  "annotation.add": (o) => ({
    kind: "annotation.add",
    source: reqOneOf(o, "source", ANNOTATION_SOURCES),
    targetPath: reqStr(o, "targetPath", "annotation.add"),
    location: reqStr(o, "location", "annotation.add"),
    excerpt: reqStr(o, "excerpt", "annotation.add"),
    comment: reqStr(o, "comment", "annotation.add"),
  }),
  "annotation.remove": (o) => ({
    kind: "annotation.remove",
    annotationId: reqStr(o, "annotationId", "annotation.remove"),
  }),
  "annotation.clear": () => ({ kind: "annotation.clear" }),
  "annotation.deliverAll": () => ({ kind: "annotation.deliverAll" }),
  "appshot.setMode": (o) => ({
    kind: "appshot.setMode",
    mode: reqOneOf(o, "mode", APPSHOT_MODES),
  }),
  "appshot.recordCapture": (o) => ({
    kind: "appshot.recordCapture",
    windowTitle: reqStr(o, "windowTitle", "appshot.recordCapture"),
    appName: reqStr(o, "appName", "appshot.recordCapture"),
    mode: reqOneOf(o, "mode", APPSHOT_MODES),
    screenshotDataUrl: optStr(o, "screenshotDataUrl", "appshot.recordCapture"),
    axTreeText: optStr(o, "axTreeText", "appshot.recordCapture"),
  }),
  "appshot.attachToComposer": () => ({ kind: "appshot.attachToComposer" }),
  "appshot.clear": () => ({ kind: "appshot.clear" }),
  "dictation.setActive": (o) => ({
    kind: "dictation.setActive",
    active: reqBool(o, "active", "dictation.setActive"),
  }),
  "dictation.setDictionary": (o) => ({
    kind: "dictation.setDictionary",
    entries: reqDictionaryEntries(o, "entries", "dictation.setDictionary"),
  }),
  "dictation.applyTranscript": (o) => ({
    kind: "dictation.applyTranscript",
    transcript: reqStr(o, "transcript", "dictation.applyTranscript"),
  }),
};
