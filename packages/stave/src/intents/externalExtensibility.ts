import type { ConfigImportSourceName, ImProviderName } from "@solir/protocol";
import type { ExtensibilityAppIntent } from "./extensibilityTypes";
import {
  failExternalField as fail,
  optBool,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  reqStrArray,
  type RawIntentObject as Obj,
} from "./externalFields";

const CONFIG_IMPORT_SOURCES: ReadonlySet<string> = new Set<ConfigImportSourceName>([
  "claude",
  "codex",
  "antigravity",
  "desktop",
]);

const IM_PROVIDERS: readonly ImProviderName[] = ["feishu", "slack", "dingtalk"];

export type ExtensibilityIntentKind = ExtensibilityAppIntent["kind"];

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

function optStrArray(o: Obj, field: string, kind: string): readonly string[] | undefined {
  if (o[field] === undefined) return undefined;
  return reqStrArray(o, field, kind);
}

function optImportSources(
  o: Obj,
  field: string,
  kind: string
): readonly ConfigImportSourceName[] | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) fail(kind, field);
  const out: ConfigImportSourceName[] = [];
  for (const item of v) {
    if (typeof item !== "string" || !CONFIG_IMPORT_SOURCES.has(item)) fail(kind, field);
    out.push(item as ConfigImportSourceName);
  }
  return out;
}

function reqStrRecord(o: Obj, field: string, kind: string): Readonly<Record<string, string>> {
  const v = o[field];
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail(kind, field);
  const out: Record<string, string> = {};
  for (const [k, item] of Object.entries(v)) {
    if (typeof item !== "string") fail(kind, field);
    out[k] = item;
  }
  return out;
}

function parseSignedPluginFields(o: Obj, kind: string) {
  return {
    pluginId: reqStr(o, "pluginId", kind),
    consentFingerprint: reqStr(o, "consentFingerprint", kind),
    manifestJson: optStr(o, "manifestJson", kind),
    ed25519SigHex: optStr(o, "ed25519SigHex", kind),
    mlDsa87SigHex: optStr(o, "mlDsa87SigHex", kind),
    ed25519PubHex: optStr(o, "ed25519PubHex", kind),
    mlDsa87PubHex: optStr(o, "mlDsa87PubHex", kind),
  };
}

export const EXTERNAL_EXTENSIBILITY_PARSERS: Readonly<
  Record<ExtensibilityIntentKind, (o: Obj) => ExtensibilityAppIntent>
> = {
  "hooks.refresh": (o) => ({
    kind: "hooks.refresh",
    projectId: optStr(o, "projectId", "hooks.refresh"),
  }),
  "hooks.reload": (o) => ({
    kind: "hooks.reload",
    projectId: optStr(o, "projectId", "hooks.reload"),
  }),
  "hooks.test": (o) => ({
    kind: "hooks.test",
    hookId: reqStr(o, "hookId", "hooks.test"),
    projectId: optStr(o, "projectId", "hooks.test"),
    sampleInputJson: optStr(o, "sampleInputJson", "hooks.test"),
  }),
  "automation.refreshHistory": (o) => ({
    kind: "automation.refreshHistory",
    automationId: optStr(o, "automationId", "automation.refreshHistory"),
    limit: optNum(o, "limit", "automation.refreshHistory"),
  }),
  "plugins.refresh": () => ({ kind: "plugins.refresh" }),
  "plugins.install": (o) => ({
    kind: "plugins.install",
    ...parseSignedPluginFields(o, "plugins.install"),
  }),
  "plugins.update": (o) => ({
    kind: "plugins.update",
    ...parseSignedPluginFields(o, "plugins.update"),
    reconsentApproved: reqBool(o, "reconsentApproved", "plugins.update"),
  }),
  "plugins.toggle": (o) => ({
    kind: "plugins.toggle",
    pluginId: reqStr(o, "pluginId", "plugins.toggle"),
    enabled: reqBool(o, "enabled", "plugins.toggle"),
  }),
  "plugins.remove": (o) => ({
    kind: "plugins.remove",
    pluginId: reqStr(o, "pluginId", "plugins.remove"),
  }),
  "plugins.configure": (o) => ({
    kind: "plugins.configure",
    pluginId: reqStr(o, "pluginId", "plugins.configure"),
    configValues: reqStrRecord(o, "configValues", "plugins.configure"),
  }),
  "plugins.testConnection": (o) => ({
    kind: "plugins.testConnection",
    pluginId: reqStr(o, "pluginId", "plugins.testConnection"),
  }),
  "plugins.reconnect": (o) => ({
    kind: "plugins.reconnect",
    pluginId: reqStr(o, "pluginId", "plugins.reconnect"),
  }),
  "plugins.action": (o) => ({
    kind: "plugins.action",
    pluginId: reqStr(o, "pluginId", "plugins.action"),
    panelId: reqStr(o, "panelId", "plugins.action"),
    action: reqStr(o, "action", "plugins.action"),
    payloadJson: optStr(o, "payloadJson", "plugins.action"),
  }),
  "plugins.runAction": (o) => ({
    kind: "plugins.runAction",
    pluginId: reqStr(o, "pluginId", "plugins.runAction"),
    panelId: reqStr(o, "panelId", "plugins.runAction"),
    action: reqStr(o, "action", "plugins.runAction"),
    projectId: optStr(o, "projectId", "plugins.runAction"),
    payloadJson: optStr(o, "payloadJson", "plugins.runAction"),
  }),
  "configImport.preview": (o) => ({
    kind: "configImport.preview",
    sources: optImportSources(o, "sources", "configImport.preview"),
  }),
  "configImport.apply": (o) => ({
    kind: "configImport.apply",
    candidateIds: reqStrArray(o, "candidateIds", "configImport.apply"),
    targetProjectId: optStr(o, "targetProjectId", "configImport.apply"),
  }),
  "sessionImport.preview": (o) => ({
    kind: "sessionImport.preview",
    sources: optStrArray(o, "sources", "sessionImport.preview"),
  }),
  "sessionImport.apply": (o) => ({
    kind: "sessionImport.apply",
    candidateIds: reqStrArray(o, "candidateIds", "sessionImport.apply"),
    targetProjectId: optStr(o, "targetProjectId", "sessionImport.apply"),
  }),
  "im.channelsList": () => ({ kind: "im.channelsList" }),
  "im.channelUpsert": (o) => ({
    kind: "im.channelUpsert",
    id: optStr(o, "id", "im.channelUpsert"),
    provider: reqOneOf(o, "provider", IM_PROVIDERS),
    displayName: reqStr(o, "displayName", "im.channelUpsert"),
    appId: reqStr(o, "appId", "im.channelUpsert"),
    defaultChatId: optStr(o, "defaultChatId", "im.channelUpsert"),
    defaultProjectId: optStr(o, "defaultProjectId", "im.channelUpsert"),
    locale: optStr(o, "locale", "im.channelUpsert"),
    enabled: optBool(o, "enabled", "im.channelUpsert"),
    allowNonRedlineApproval: optBool(o, "allowNonRedlineApproval", "im.channelUpsert"),
    credentialKeyRef: optStr(o, "credentialKeyRef", "im.channelUpsert"),
  }),
  "im.channelToggle": (o) => ({
    kind: "im.channelToggle",
    id: reqStr(o, "id", "im.channelToggle"),
    enabled: reqBool(o, "enabled", "im.channelToggle"),
  }),
  "im.channelDelete": (o) => ({
    kind: "im.channelDelete",
    id: reqStr(o, "id", "im.channelDelete"),
  }),
  "updater.check": (o) => ({
    kind: "updater.check",
    manifestJson: optStr(o, "manifestJson", "updater.check"),
    channel: optStr(o, "channel", "updater.check"),
  }),
  "updater.stage": (o) => ({
    kind: "updater.stage",
    manifestJson: reqStr(o, "manifestJson", "updater.stage"),
    bundlePath: reqStr(o, "bundlePath", "updater.stage"),
    ed25519SigHex: optStr(o, "ed25519SigHex", "updater.stage"),
    mlDsa87SigHex: optStr(o, "mlDsa87SigHex", "updater.stage"),
    ed25519PubHex: optStr(o, "ed25519PubHex", "updater.stage"),
    mlDsa87PubHex: optStr(o, "mlDsa87PubHex", "updater.stage"),
  }),
};
