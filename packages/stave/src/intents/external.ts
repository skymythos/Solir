// L0 External Bridge Intent Parser — validates untrusted `unknown` JSON payloads from
// native hosts (`window.solirDispatchIntent`) into strongly typed `AppIntent` values.
import type { ThemePreference, ViewportClass } from "@solir/native-spec";
import type {
  ConversationDetailMode,
  GrantScopeName,
  PathAccessName,
  PermissionModeName,
  ToolInstallOption,
} from "@solir/protocol";
import {
  failExternalField as fail,
  optBool,
  optOneOf,
  optStr,
  reqBool,
  reqLocalePref,
  reqNullableStr,
  reqOneOf,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
import { parsePrimaryTab, parseWorkbenchTab } from "./parse";
import { COMBINED_EXTRA_PARSERS, type CombinedExtraIntentKind } from "./externalCombined";
import { parseChatSendExtra, parseProjectCreateExtra } from "./externalExtras";
import type { AppIntent } from "./types";

const THEMES: readonly ThemePreference[] = ["system", "light", "dark"];
const DETAIL_MODES: readonly ConversationDetailMode[] = ["STEPS_COMMANDS", "STEPS_PROSE"];
const VIEWPORTS: readonly ViewportClass[] = ["compact", "medium", "wide"];
const DECISIONS: readonly ("approved" | "rejected")[] = ["approved", "rejected"];
const PATH_ACCESSES: readonly PathAccessName[] = ["read_only", "read_write"];
const GRANT_SCOPES: readonly GrantScopeName[] = ["once", "project", "deny"];
const PERMISSION_MODES: readonly PermissionModeName[] = ["strict", "standard", "auto"];
const INSTALL_METHODS: readonly ToolInstallOption["kind"][] = [
  "official_binary",
  "mise",
  "homebrew",
  "npm",
  "cargo",
];

const CORE_EXTERNAL_PARSERS: Readonly<
  Record<Exclude<AppIntent["kind"], CombinedExtraIntentKind>, (o: Obj) => AppIntent>
> = {
  "session.bootstrap": () => ({ kind: "session.bootstrap" }),
  "session.select": (o) => ({
    kind: "session.select",
    sessionId: reqStr(o, "sessionId", "session.select"),
  }),
  "session.delete": (o) => ({
    kind: "session.delete",
    sessionId: reqStr(o, "sessionId", "session.delete"),
  }),
  "session.setArchived": (o) => ({
    kind: "session.setArchived",
    sessionId: reqStr(o, "sessionId", "session.setArchived"),
    archived: reqBool(o, "archived", "session.setArchived"),
  }),
  "session.stop": (o) => ({
    kind: "session.stop",
    sessionId: reqStr(o, "sessionId", "session.stop"),
  }),
  "session.fork": (o) => ({
    kind: "session.fork",
    sessionId: reqStr(o, "sessionId", "session.fork"),
    newWorktree: optBool(o, "newWorktree", "session.fork"),
  }),
  "chat.send": parseChatSendExtra,
  "sidechat.send": (o) => ({
    kind: "sidechat.send",
    prompt: reqStr(o, "prompt", "sidechat.send"),
    idempotencyKey: reqStr(o, "idempotencyKey", "sidechat.send"),
  }),
  "block.toggleCollapse": (o) => ({
    kind: "block.toggleCollapse",
    blockId: reqStr(o, "blockId", "block.toggleCollapse"),
  }),
  "nav.setTab": (o) => {
    const tab = parsePrimaryTab(o.tab);
    if (!tab) fail("nav.setTab", "tab");
    return { kind: "nav.setTab", tab };
  },
  "nav.setSearch": (o) => ({ kind: "nav.setSearch", query: reqStr(o, "query", "nav.setSearch") }),
  "nav.setCli": (o) => ({ kind: "nav.setCli", cli: reqStr(o, "cli", "nav.setCli") }),
  "ui.toggleSidebar": () => ({ kind: "ui.toggleSidebar" }),
  "ui.setMobileDrawer": (o) => ({
    kind: "ui.setMobileDrawer",
    open: reqBool(o, "open", "ui.setMobileDrawer"),
  }),
  "ui.toggleWorkbench": (o) => {
    if (o.tab === undefined) return { kind: "ui.toggleWorkbench" };
    const tab = parseWorkbenchTab(o.tab);
    if (!tab) fail("ui.toggleWorkbench", "tab");
    return { kind: "ui.toggleWorkbench", tab };
  },
  "ui.setWorkbenchTab": (o) => {
    const tab = parseWorkbenchTab(o.tab);
    if (!tab) fail("ui.setWorkbenchTab", "tab");
    return { kind: "ui.setWorkbenchTab", tab };
  },
  "ui.toggleSideChat": () => ({ kind: "ui.toggleSideChat" }),
  "ui.setSpotlight": (o) => ({
    kind: "ui.setSpotlight",
    open: reqBool(o, "open", "ui.setSpotlight"),
  }),
  "ui.setNewProjectDialog": (o) => ({
    kind: "ui.setNewProjectDialog",
    open: reqBool(o, "open", "ui.setNewProjectDialog"),
  }),
  "ui.setSettingsDialog": (o) => ({
    kind: "ui.setSettingsDialog",
    open: reqBool(o, "open", "ui.setSettingsDialog"),
  }),
  "ui.setTheme": (o) => ({ kind: "ui.setTheme", preference: reqOneOf(o, "preference", THEMES) }),
  "ui.setConversationDetailMode": (o) => ({
    kind: "ui.setConversationDetailMode",
    mode: reqOneOf(o, "mode", DETAIL_MODES),
  }),
  "ui.setLocale": (o) => ({ kind: "ui.setLocale", preference: reqLocalePref(o) }),
  "ui.setViewportClass": (o) => ({
    kind: "ui.setViewportClass",
    viewportClass: reqOneOf(o, "viewportClass", VIEWPORTS),
  }),
  "ui.clearToast": () => ({ kind: "ui.clearToast" }),
  "project.create": parseProjectCreateExtra,
  "project.setArchived": (o) => ({
    kind: "project.setArchived",
    projectId: reqStr(o, "projectId", "project.setArchived"),
    archived: reqBool(o, "archived", "project.setArchived"),
  }),
  "project.delete": (o) => ({
    kind: "project.delete",
    projectId: reqStr(o, "projectId", "project.delete"),
  }),
  "approval.openModal": (o) => ({
    kind: "approval.openModal",
    approvalId: reqNullableStr(o, "approvalId", "approval.openModal"),
  }),
  "approval.resolve": (o) => ({
    kind: "approval.resolve",
    approvalId: reqStr(o, "approvalId", "approval.resolve"),
    decision: reqOneOf(o, "decision", DECISIONS),
    actor: reqStr(o, "actor", "approval.resolve"),
    comment: optStr(o, "comment", "approval.resolve"),
    idempotencyKey: reqStr(o, "idempotencyKey", "approval.resolve"),
  }),
  "sandbox.moveRoot": (o) => ({
    kind: "sandbox.moveRoot",
    newRootPath: reqStr(o, "newRootPath", "sandbox.moveRoot"),
  }),
  "sandbox.setDiscovery": (o) => ({
    kind: "sandbox.setDiscovery",
    allowPathScan: reqBool(o, "allowPathScan", "sandbox.setDiscovery"),
    allowAuthCheck: reqBool(o, "allowAuthCheck", "sandbox.setDiscovery"),
  }),
  "sandbox.grantPath": (o) => ({
    kind: "sandbox.grantPath",
    path: reqStr(o, "path", "sandbox.grantPath"),
    access: reqOneOf(o, "access", PATH_ACCESSES),
    scope: reqOneOf(o, "scope", GRANT_SCOPES),
    projectId: optStr(o, "projectId", "sandbox.grantPath"),
  }),
  "sandbox.revokePath": (o) => ({
    kind: "sandbox.revokePath",
    path: reqStr(o, "path", "sandbox.revokePath"),
    projectId: optStr(o, "projectId", "sandbox.revokePath"),
  }),
  "sandbox.allowDomain": (o) => ({
    kind: "sandbox.allowDomain",
    host: reqStr(o, "host", "sandbox.allowDomain"),
    scope: reqOneOf(o, "scope", GRANT_SCOPES),
    projectId: optStr(o, "projectId", "sandbox.allowDomain"),
  }),
  "sandbox.removeDomain": (o) => ({
    kind: "sandbox.removeDomain",
    host: reqStr(o, "host", "sandbox.removeDomain"),
    projectId: optStr(o, "projectId", "sandbox.removeDomain"),
  }),
  "sandbox.importAuth": (o) => ({
    kind: "sandbox.importAuth",
    toolId: reqStr(o, "toolId", "sandbox.importAuth"),
    profileId: optStr(o, "profileId", "sandbox.importAuth"),
  }),
  "sandbox.setComputerUse": (o) => ({
    kind: "sandbox.setComputerUse",
    enabled: reqBool(o, "enabled", "sandbox.setComputerUse"),
  }),
  "computerUse.refreshStatus": () => ({ kind: "computerUse.refreshStatus" }),
  "computerUse.requestPermissions": () => ({ kind: "computerUse.requestPermissions" }),
  "tools.scan": (o) => ({
    kind: "tools.scan",
    includeAuthCheck: optBool(o, "includeAuthCheck", "tools.scan"),
  }),
  "tools.setPath": (o) => ({
    kind: "tools.setPath",
    toolId: reqStr(o, "toolId", "tools.setPath"),
    customPath: reqStr(o, "customPath", "tools.setPath"),
  }),
  "tools.install": (o) => ({
    kind: "tools.install",
    toolId: reqStr(o, "toolId", "tools.install"),
    method: optOneOf(o, "method", INSTALL_METHODS),
  }),
  "tools.upgrade": (o) => ({ kind: "tools.upgrade", toolId: reqStr(o, "toolId", "tools.upgrade") }),
  "settings.setPermissionMode": (o) => ({
    kind: "settings.setPermissionMode",
    mode: reqOneOf(o, "mode", PERMISSION_MODES),
  }),
  "secrets.check": (o) => ({
    kind: "secrets.check",
    keys: reqStrArray(o, "keys", "secrets.check"),
  }),
  "secrets.set": (o) => ({
    kind: "secrets.set",
    key: reqStr(o, "key", "secrets.set"),
    value: reqStr(o, "value", "secrets.set"),
  }),
  "secrets.delete": (o) => ({ kind: "secrets.delete", key: reqStr(o, "key", "secrets.delete") }),
  "sandbox.pickAndGrantPath": (o) => ({
    kind: "sandbox.pickAndGrantPath",
    access: reqOneOf(o, "access", PATH_ACCESSES),
    scope: reqOneOf(o, "scope", GRANT_SCOPES),
    projectId: optStr(o, "projectId", "sandbox.pickAndGrantPath"),
  }),
  "workspace.openInHost": (o) => ({
    kind: "workspace.openInHost",
    path: reqStr(o, "path", "workspace.openInHost"),
  }),
  "ui.copyText": (o) => ({
    kind: "ui.copyText",
    text: reqStr(o, "text", "ui.copyText"),
    label: optStr(o, "label", "ui.copyText"),
  }),
  "ui.notify": (o) => ({
    kind: "ui.notify",
    title: reqStr(o, "title", "ui.notify"),
    body: reqStr(o, "body", "ui.notify"),
  }),
  "cache.evict": (o) => ({ kind: "cache.evict", handle: reqStr(o, "handle", "cache.evict") }),
};

const EXTERNAL_PARSERS: Readonly<Record<AppIntent["kind"], (o: Obj) => AppIntent>> = {
  ...CORE_EXTERNAL_PARSERS,
  ...COMBINED_EXTRA_PARSERS,
};

export function parseExternalAppIntent(raw: unknown): AppIntent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("L0 intent parse error: expected JSON object");
  }
  const obj = raw as Obj;
  if (typeof obj.kind !== "string") {
    throw new Error("L0 intent parse error: missing string kind");
  }
  if (!Object.hasOwn(EXTERNAL_PARSERS, obj.kind)) {
    throw new Error(`L0 intent parse error: unknown kind "${obj.kind}"`);
  }
  return EXTERNAL_PARSERS[obj.kind as AppIntent["kind"]](obj);
}
