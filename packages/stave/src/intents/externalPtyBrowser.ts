import { parseBrowserStyle } from "../state/browserStyle";
import { parsePageAction, parseLibraryEdit } from "./browserActions";
import type { PtyProfileName } from "@solir/protocol";
import type { BrowserBoundsRect, BrowserPartitionMode } from "../state/store";
import {
  failExternalField as fail,
  optBool,
  optOneOf,
  optStr,
  reqBool,
  reqNullableStr,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
import type { BrowserAppIntent, PtyAppIntent } from "./ptyBrowserTypes";
import type { AppIntent } from "./types";
function publicPageAction(raw: unknown) {
  const command = parsePageAction(raw);
  if (!command || command.action === "openExternal" || command.action === "print")
    return fail("browser.pageAction", "command");
  return command;
}

const PTY_PROFILES: readonly PtyProfileName[] = ["sandboxed", "host_shell"];
const BROWSER_MODES: readonly BrowserPartitionMode[] = ["user", "sandbox_preview"];
const BROWSER_ACTORS: readonly ("user" | "agent")[] = ["user", "agent"];

function reqNum(obj: Obj, field: string, kind: string): number {
  const v = obj[field];
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function optNum(obj: Obj, field: string, kind: string): number | undefined {
  const v = obj[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function optStrArray(obj: Obj, field: string, kind: string): readonly string[] | undefined {
  if (obj[field] === undefined) return undefined;
  return reqStrArray(obj, field, kind);
}

function reqBounds(obj: Obj, field: string, kind: string): BrowserBoundsRect {
  const raw = obj[field];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(kind, field);
  const rec = raw as Obj;
  return {
    scale: optNum(rec, "scale", kind),
    x: reqNum(rec, "x", kind),
    y: reqNum(rec, "y", kind),
    width: reqNum(rec, "width", kind),
    height: reqNum(rec, "height", kind),
  };
}

function optBounds(obj: Obj, field: string, kind: string): BrowserBoundsRect | undefined {
  if (obj[field] === undefined) return undefined;
  return reqBounds(obj, field, kind);
}

export type PtyBrowserIntentKind = PtyAppIntent["kind"] | BrowserAppIntent["kind"];

export const EXTERNAL_PTY_BROWSER_PARSERS: Readonly<
  Record<PtyBrowserIntentKind, (o: Obj) => AppIntent>
> = {
  "pty.list": (o) => ({
    kind: "pty.list",
    projectId: optStr(o, "projectId", "pty.list"),
  }),
  "pty.sources": () => fail("pty.sources", "action"),
  "pty.spawn": (o) => {
    if ("sourceKey" in o || "replaceSessionId" in o) return fail("pty.spawn", "sourceKey");
    return {
      kind: "pty.spawn",
      profile: optOneOf(o, "profile", PTY_PROFILES),
      projectId: optStr(o, "projectId", "pty.spawn"),
      cwd: optStr(o, "cwd", "pty.spawn"),
      cols: optNum(o, "cols", "pty.spawn"),
      rows: optNum(o, "rows", "pty.spawn"),
      shell: optStr(o, "shell", "pty.spawn"),
    };
  },
  "pty.resize": (o) => ({
    kind: "pty.resize",
    sessionId: reqStr(o, "sessionId", "pty.resize"),
    cols: reqNum(o, "cols", "pty.resize"),
    rows: reqNum(o, "rows", "pty.resize"),
  }),
  "pty.kill": (o) => ({
    kind: "pty.kill",
    sessionId: reqStr(o, "sessionId", "pty.kill"),
  }),
  "pty.select": (o) => ({
    kind: "pty.select",
    sessionId: reqNullableStr(o, "sessionId", "pty.select"),
  }),
  "pty.writeStdin": (o) => ({
    kind: "pty.writeStdin",
    sessionId: reqStr(o, "sessionId", "pty.writeStdin"),
    data: reqStr(o, "data", "pty.writeStdin"),
  }),
  "browser.openTab": (o) => ({
    kind: "browser.openTab",
    tabId: optStr(o, "tabId", "browser.openTab"),
    url: reqStr(o, "url", "browser.openTab"),
    mode: optOneOf(o, "mode", BROWSER_MODES),
    bounds: optBounds(o, "bounds", "browser.openTab"),
    allowedHosts: optStrArray(o, "allowedHosts", "browser.openTab"),
  }),
  "browser.activateTab": (o) => ({
    kind: "browser.activateTab",
    tabId: reqStr(o, "tabId", "browser.activateTab"),
    bounds: optBounds(o, "bounds", "browser.activateTab"),
  }),
  "browser.manage": () => fail("browser.manage", "external"),
  "browser.deviceDefault": (o) => ({
    kind: "browser.deviceDefault",
    enabled: reqBool(o, "enabled", "browser.deviceDefault"),
  }),
  "browser.pageAction": (o) => ({
    kind: "browser.pageAction",
    tabId: reqStr(o, "tabId", "browser.pageAction"),
    command: publicPageAction(o.command),
  }),
  "browser.library": (o) => ({
    kind: "browser.library",
    edit: parseLibraryEdit(o.edit) ?? fail("browser.library", "edit"),
  }),
  "browser.closeTab": (o) => ({
    kind: "browser.closeTab",
    tabId: reqStr(o, "tabId", "browser.closeTab"),
  }),
  "browser.navigate": (o) => ({
    kind: "browser.navigate",
    tabId: optStr(o, "tabId", "browser.navigate"),
    url: reqStr(o, "url", "browser.navigate"),
    actor: optOneOf(o, "actor", BROWSER_ACTORS),
    allowedHosts: optStrArray(o, "allowedHosts", "browser.navigate"),
  }),
  "browser.goBack": (o) => ({
    kind: "browser.goBack",
    tabId: optStr(o, "tabId", "browser.goBack"),
  }),
  "browser.goForward": (o) => ({
    kind: "browser.goForward",
    tabId: optStr(o, "tabId", "browser.goForward"),
  }),
  "browser.reload": (o) => ({
    kind: "browser.reload",
    tabId: optStr(o, "tabId", "browser.reload"),
  }),
  "browser.toggleDevTools": (o) => ({
    kind: "browser.toggleDevTools",
    tabId: optStr(o, "tabId", "browser.toggleDevTools"),
  }),
  "browser.setBounds": (o) => ({
    kind: "browser.setBounds",
    bounds: reqBounds(o, "bounds", "browser.setBounds"),
  }),
  "browser.setModalVisible": (o) => ({
    kind: "browser.setModalVisible",
    visible: reqBool(o, "visible", "browser.setModalVisible"),
  }),
  "browser.setAgentActive": (o) => ({
    kind: "browser.setAgentActive",
    tabId: optStr(o, "tabId", "browser.setAgentActive"),
    active: reqBool(o, "active", "browser.setAgentActive"),
    allowedHosts: optStrArray(o, "allowedHosts", "browser.setAgentActive"),
  }),
  "browser.setAnnotationMode": (o) => ({
    kind: "browser.setAnnotationMode",
    tabId: optStr(o, "tabId", "browser.setAnnotationMode"),
    enabled: reqBool(o, "enabled", "browser.setAnnotationMode"),
  }),
  "browser.adjustAnnotation": (o) => ({
    kind: "browser.adjustAnnotation",
    id: reqStr(o, "id", "browser.adjustAnnotation"),
    style: parseBrowserStyle(o.style) ?? fail("browser.adjustAnnotation", "style"),
    adjusting: reqBool(o, "adjusting", "browser.adjustAnnotation"),
  }),
  "browser.updateAnnotationComment": (o) => ({
    cancel: optBool(o, "cancel", "browser.updateAnnotationComment"),
    kind: "browser.updateAnnotationComment",
    id: reqStr(o, "id", "browser.updateAnnotationComment"),
    comment: reqStr(o, "comment", "browser.updateAnnotationComment"),
    draft: optBool(o, "draft", "browser.updateAnnotationComment"),
  }),
  "browser.removeAnnotation": (o) => ({
    kind: "browser.removeAnnotation",
    id: reqStr(o, "id", "browser.removeAnnotation"),
  }),
  "browser.clearAnnotations": () => ({ kind: "browser.clearAnnotations" }),
  "browser.submitAnnotationsBatch": (o) => ({
    kind: "browser.submitAnnotationsBatch",
    extraPrompt: optStr(o, "extraPrompt", "browser.submitAnnotationsBatch"),
  }),
  "browser.setCookieDialogOpen": (o) => ({
    kind: "browser.setCookieDialogOpen",
    open: reqBool(o, "open", "browser.setCookieDialogOpen"),
  }),
  "browser.importJsonCookies": (o) => ({
    kind: "browser.importJsonCookies",
    rawPayload: reqStr(o, "rawPayload", "browser.importJsonCookies"),
    domainFilter: optStr(o, "domainFilter", "browser.importJsonCookies"),
  }),
  "browser.clearCookies": () => ({ kind: "browser.clearCookies" }),
};
