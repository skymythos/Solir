import type { MaasConnectorType } from "@solir/protocol";
import {
  failExternalField as fail,
  optBool,
  optOneOf,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";
import { isPlainRecord } from "../a2ui/engine";
import type { JsonObject, JsonValue } from "../types/json";
import { EXTERNAL_WORKSPACE_PARSERS, type WorkspaceIntentKind } from "./externalWorkspace";
import type { A2uiAppIntent } from "./a2uiTypes";
import { EXTERNAL_PTY_BROWSER_PARSERS, type PtyBrowserIntentKind } from "./externalPtyBrowser";
import {
  EXTERNAL_WORKSPACE_CATALOG_PARSERS,
  type WorkspaceCatalogIntentKind,
} from "./externalWorkspaceCatalog";
import type { MaasAppIntent } from "./maasTypes";
import { parseSettingsSection } from "./parse";
import type { AppIntent } from "./types";

const CONNECTORS: readonly MaasConnectorType[] = ["apigo", "skymythos", "generic"];
const GATEWAY_KINDS: readonly ("auto" | "apigo" | "generic")[] = ["auto", "apigo", "generic"];
const ROUTING_MODES: readonly ("native" | "maas")[] = ["native", "maas"];

function optStrArray(obj: Obj, field: string, kind: string): readonly string[] | undefined {
  if (obj[field] === undefined) return undefined;
  return reqStrArray(obj, field, kind);
}

function reqStrMapArray(
  obj: Obj,
  field: string,
  kind: string
): Readonly<Record<string, readonly string[]>> {
  const v = obj[field];
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(kind, field);
  const out: Record<string, readonly string[]> = {};
  for (const [k, list] of Object.entries(v as Obj)) {
    if (!Array.isArray(list) || !list.every((it) => typeof it === "string")) fail(kind, field);
    out[k] = list;
  }
  return out;
}

function optStrRecord(
  obj: Obj,
  field: string,
  kind: string
): Readonly<Record<string, string>> | undefined {
  const v = obj[field];
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object" || Array.isArray(v)) fail(kind, field);
  const out: Record<string, string> = {};
  for (const [k, item] of Object.entries(v as Obj)) {
    if (typeof item !== "string") fail(kind, field);
    out[k] = item;
  }
  return out;
}

export type ExtraIntentKind =
  | "session.create"
  | "session.purgeArchived"
  | "workspace.refreshDiff"
  | "chat.stop"
  | "block.toggleBookmark"
  | "nav.setSettingsSection"
  | "nav.setModel"
  | "nav.setEffort"
  | "composer.addAttachment"
  | "composer.removeAttachment"
  | "composer.edit"
  | "composer.uploadAttachment"
  | "composer.toggleSkill"
  | "composer.toggleMcp"
  | "project.setDraft"
  | "project.addDraftDir"
  | "project.removeDraftDir"
  | "project.pickDirectory"
  | "project.select"
  | MaasAppIntent["kind"]
  | PtyBrowserIntentKind
  | WorkspaceIntentKind
  | A2uiAppIntent["kind"]
  | WorkspaceCatalogIntentKind;

export const EXTERNAL_EXTRA_PARSERS: Readonly<Record<ExtraIntentKind, (o: Obj) => AppIntent>> = {
  "session.create": (o) => ({
    kind: "session.create",
    title: optStr(o, "title", "session.create"),
    cli: optStr(o, "cli", "session.create"),
    projectId: optStr(o, "projectId", "session.create"),
    agentProfileId: optStr(o, "agentProfileId", "session.create"),
    parentSessionId: optStr(o, "parentSessionId", "session.create"),
    useWorktree: optBool(o, "useWorktree", "session.create"),
  }),
  "session.purgeArchived": (o) => ({
    kind: "session.purgeArchived",
    sessionIds: optStrArray(o, "sessionIds", "session.purgeArchived"),
  }),
  "workspace.refreshDiff": () => ({ kind: "workspace.refreshDiff" }),
  "chat.stop": () => ({ kind: "chat.stop" }),
  "block.toggleBookmark": (o) => ({
    kind: "block.toggleBookmark",
    sessionId: reqStr(o, "sessionId", "block.toggleBookmark"),
    blockId: reqStr(o, "blockId", "block.toggleBookmark"),
  }),
  "nav.setSettingsSection": (o) => {
    const section = parseSettingsSection(o.section);
    if (!section) fail("nav.setSettingsSection", "section");
    return { kind: "nav.setSettingsSection", section };
  },
  "nav.setModel": (o) => ({ kind: "nav.setModel", model: reqStr(o, "model", "nav.setModel") }),
  "nav.setEffort": (o) => ({ kind: "nav.setEffort", effort: reqStr(o, "effort", "nav.setEffort") }),
  "composer.addAttachment": (o) => ({
    kind: "composer.addAttachment",
    path: reqStr(o, "path", "composer.addAttachment"),
  }),
  "composer.removeAttachment": (o) => ({
    kind: "composer.removeAttachment",
    path: reqStr(o, "path", "composer.removeAttachment"),
  }),
  "composer.edit": (o) => ({
    kind: "composer.edit",
    text: reqStr(o, "text", "composer.edit"),
    sideChat: optBool(o, "sideChat", "composer.edit"),
    viewKey: reqStr(o, "viewKey", "composer.edit"),
  }),
  "composer.uploadAttachment": (o) => ({
    viewKey: optStr(o, "viewKey", "composer.uploadAttachment"),
    mediaType: optStr(o, "mediaType", "composer.uploadAttachment"),
    kind: "composer.uploadAttachment",
    filename: reqStr(o, "filename", "composer.uploadAttachment"),
    contentBase64: reqStr(o, "contentBase64", "composer.uploadAttachment"),
  }),
  "composer.toggleSkill": (o) => ({
    kind: "composer.toggleSkill",
    name: reqStr(o, "name", "composer.toggleSkill"),
  }),
  "composer.toggleMcp": (o) => ({
    kind: "composer.toggleMcp",
    name: reqStr(o, "name", "composer.toggleMcp"),
  }),
  "project.setDraft": (o) => ({
    kind: "project.setDraft",
    name: optStr(o, "name", "project.setDraft"),
    dir: optStr(o, "dir", "project.setDraft"),
  }),
  "project.addDraftDir": (o) => ({
    kind: "project.addDraftDir",
    dir: reqStr(o, "dir", "project.addDraftDir"),
  }),
  "project.removeDraftDir": (o) => ({
    kind: "project.removeDraftDir",
    dir: reqStr(o, "dir", "project.removeDraftDir"),
  }),
  "project.pickDirectory": () => ({ kind: "project.pickDirectory" }),
  "project.select": (o) => {
    const raw = o.projectId;
    if (raw !== null && typeof raw !== "string") fail("project.select", "projectId");
    return { kind: "project.select", projectId: raw };
  },
  "maas.upsertProvider": (o) => ({
    kind: "maas.upsertProvider",
    id: optStr(o, "id", "maas.upsertProvider"),
    name: reqStr(o, "name", "maas.upsertProvider"),
    baseUrl: reqStr(o, "baseUrl", "maas.upsertProvider"),
    connectorType: optOneOf(o, "connectorType", CONNECTORS),
    gatewayKind: optOneOf(o, "gatewayKind", GATEWAY_KINDS),
    enabled: optBool(o, "enabled", "maas.upsertProvider"),
    autoSync: optBool(o, "autoSync", "maas.upsertProvider"),
  }),
  "maas.syncProvider": (o) => ({
    kind: "maas.syncProvider",
    providerId: reqStr(o, "providerId", "maas.syncProvider"),
    resetAssignments: optBool(o, "resetAssignments", "maas.syncProvider"),
  }),
  "maas.updateAssignments": (o) => ({
    kind: "maas.updateAssignments",
    providerId: reqStr(o, "providerId", "maas.updateAssignments"),
    cliAssignments: reqStrMapArray(o, "cliAssignments", "maas.updateAssignments"),
    modelProtocols: optStrRecord(o, "modelProtocols", "maas.updateAssignments"),
  }),
  "maas.setProviderEnabled": (o) => ({
    kind: "maas.setProviderEnabled",
    providerId: reqStr(o, "providerId", "maas.setProviderEnabled"),
    enabled: reqBool(o, "enabled", "maas.setProviderEnabled"),
  }),
  "maas.deleteProvider": (o) => ({
    kind: "maas.deleteProvider",
    providerId: reqStr(o, "providerId", "maas.deleteProvider"),
  }),
  "maas.setCliRouting": (o) => ({
    kind: "maas.setCliRouting",
    cli: reqStr(o, "cli", "maas.setCliRouting"),
    mode: reqOneOf(o, "mode", ROUTING_MODES),
    providerId: optStr(o, "providerId", "maas.setCliRouting"),
    defaultModel: optStr(o, "defaultModel", "maas.setCliRouting"),
  }),
  ...EXTERNAL_PTY_BROWSER_PARSERS,
  ...EXTERNAL_WORKSPACE_PARSERS,
  ...EXTERNAL_WORKSPACE_CATALOG_PARSERS,
  "a2ui.setDataValue": (o) => {
    let val: JsonValue = null;
    if (o.value !== undefined) val = o.value as JsonValue;
    return {
      kind: "a2ui.setDataValue",
      blockId: reqStr(o, "blockId", "a2ui.setDataValue"),
      path: reqStr(o, "path", "a2ui.setDataValue"),
      value: val,
    };
  },
  "a2ui.submitAction": (o) => {
    let context: JsonObject = {};
    if (o.context !== undefined) {
      if (!isPlainRecord(o.context)) fail("a2ui.submitAction", "context");
      context = o.context;
    }
    return {
      kind: "a2ui.submitAction",
      sessionId: reqStr(o, "sessionId", "a2ui.submitAction"),
      blockId: reqStr(o, "blockId", "a2ui.submitAction"),
      surfaceId: reqStr(o, "surfaceId", "a2ui.submitAction"),
      sourceComponentId: reqStr(o, "sourceComponentId", "a2ui.submitAction"),
      actionName: reqStr(o, "actionName", "a2ui.submitAction"),
      context,
      idempotencyKey: optStr(o, "idempotencyKey", "a2ui.submitAction"),
    };
  },
};

export function parseChatSendExtra(o: Obj): AppIntent {
  return {
    kind: "chat.send",
    isolated: optBool(o, "isolated", "chat.send"),
    sessionId: optStr(o, "sessionId", "chat.send") ?? "",
    prompt: reqStr(o, "prompt", "chat.send"),
    cli: reqStr(o, "cli", "chat.send"),
    model: optStr(o, "model", "chat.send"),
    effort: optStr(o, "effort", "chat.send"),
    attachments: optStrArray(o, "attachments", "chat.send"),
    mountedSkills: optStrArray(o, "mountedSkills", "chat.send"),
    mountedMcps: optStrArray(o, "mountedMcps", "chat.send"),
    idempotencyKey: reqStr(o, "idempotencyKey", "chat.send"),
  };
}

export function parseProjectCreateExtra(o: Obj): AppIntent {
  return {
    kind: "project.create",
    name: reqStr(o, "name", "project.create"),
    dir: reqStr(o, "dir", "project.create"),
    dirs: optStrArray(o, "dirs", "project.create"),
    coordinatorCli: reqStr(o, "coordinatorCli", "project.create"),
  };
}
