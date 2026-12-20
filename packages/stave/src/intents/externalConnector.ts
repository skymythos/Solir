import type { ConnectorBrowserModeName, ExecutionEnvironmentName } from "@solir/protocol";
import type { SidebarEnvFilter } from "../state/types";
import type { ConnectorAppIntent, ConnectorDirectoryPayload } from "./connectorTypes";
import {
  failExternalField as fail,
  optBool,
  optStr,
  reqBool,
  reqOneOf,
  reqStr,
  type RawIntentObject as Obj,
} from "./externalFields";

const ENV_VALUES: readonly ExecutionEnvironmentName[] = ["local", "remote", "ssh"];
const BROWSER_MODE_VALUES: readonly ConnectorBrowserModeName[] = ["isolated", "attach"];
const FILTER_VALUES: readonly SidebarEnvFilter[] = ["all", "local", "remote"];

export type ConnectorIntentKind = ConnectorAppIntent["kind"];

function parseDirectoriesField(o: Obj, kind: string): readonly ConnectorDirectoryPayload[] {
  const raw = o.directories;
  if (!Array.isArray(raw)) fail(kind, "directories");
  return raw.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      fail(kind, "directories");
    }
    const rec = item as Obj;
    return {
      id: optStr(rec, "id", kind) ?? "",
      path: reqStr(rec, "path", kind),
      label: optStr(rec, "label", kind) ?? "",
      branch: optStr(rec, "branch", kind),
    };
  });
}

function optStringArray(o: Obj, field: string, kind: string): readonly string[] | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) fail(kind, field);
  return v;
}

function optNum(o: Obj, field: string, kind: string): number | undefined {
  const v = o[field];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(kind, field);
  return v;
}

export const EXTERNAL_CONNECTOR_PARSERS: Readonly<
  Record<ConnectorIntentKind, (o: Obj) => ConnectorAppIntent>
> = {
  "connector.pair": (o) => ({
    kind: "connector.pair",
    endpointUrl: reqStr(o, "endpointUrl", "connector.pair"),
    label: optStr(o, "label", "connector.pair"),
    pairingCode: reqStr(o, "pairingCode", "connector.pair"),
    deviceName: optStr(o, "deviceName", "connector.pair"),
  }),
  "connector.switchCluster": (o) => ({
    kind: "connector.switchCluster",
    clusterId: reqStr(o, "clusterId", "connector.switchCluster"),
  }),
  "connector.unpair": (o) => ({
    kind: "connector.unpair",
    clusterId: optStr(o, "clusterId", "connector.unpair"),
  }),
  "connector.saveDirectories": (o) => ({
    kind: "connector.saveDirectories",
    clusterId: optStr(o, "clusterId", "connector.saveDirectories"),
    directories: parseDirectoriesField(o, "connector.saveDirectories"),
  }),
  "connector.pickDirectory": (o) => ({
    kind: "connector.pickDirectory",
    clusterId: optStr(o, "clusterId", "connector.pickDirectory"),
  }),
  "connector.removeDirectory": (o) => ({
    kind: "connector.removeDirectory",
    clusterId: optStr(o, "clusterId", "connector.removeDirectory"),
    directoryId: reqStr(o, "directoryId", "connector.removeDirectory"),
  }),
  "connector.refreshRemote": (o) => ({
    kind: "connector.refreshRemote",
    clusterId: optStr(o, "clusterId", "connector.refreshRemote"),
    page: optNum(o, "page", "connector.refreshRemote"),
  }),
  "connector.setTargetEnv": (o) => ({
    kind: "connector.setTargetEnv",
    env: reqOneOf(o, "env", ENV_VALUES),
    clusterId: optStr(o, "clusterId", "connector.setTargetEnv"),
    sshHostId: optStr(o, "sshHostId", "connector.setTargetEnv"),
  }),
  "connector.setSidebarFilter": (o) => ({
    kind: "connector.setSidebarFilter",
    filter: reqOneOf(o, "filter", FILTER_VALUES),
  }),
  "connector.setQuickPairModal": (o) => ({
    kind: "connector.setQuickPairModal",
    open: reqBool(o, "open", "connector.setQuickPairModal"),
  }),
  "connector.startOppositeEnvSession": () => ({
    kind: "connector.startOppositeEnvSession",
  }),
  "connector.scanMaterials": (o) => ({
    kind: "connector.scanMaterials",
    clusterId: optStr(o, "clusterId", "connector.scanMaterials"),
    includeSessions: optBool(o, "includeSessions", "connector.scanMaterials"),
  }),
  "connector.pushMaterials": (o) => ({
    kind: "connector.pushMaterials",
    clusterId: optStr(o, "clusterId", "connector.pushMaterials"),
    selectedIds: optStringArray(o, "selectedIds", "connector.pushMaterials") ?? [],
  }),
  "connector.exportMaterialsZip": (o) => ({
    kind: "connector.exportMaterialsZip",
    clusterId: optStr(o, "clusterId", "connector.exportMaterialsZip"),
    selectedIds: optStringArray(o, "selectedIds", "connector.exportMaterialsZip") ?? [],
    destinationPath: optStr(o, "destinationPath", "connector.exportMaterialsZip"),
  }),
  "connector.setBrowserMode": (o) => ({
    kind: "connector.setBrowserMode",
    clusterId: optStr(o, "clusterId", "connector.setBrowserMode"),
    mode: reqOneOf(o, "mode", BROWSER_MODE_VALUES),
  }),
  "connector.openDeepLink": (o) => ({
    kind: "connector.openDeepLink",
    url: reqStr(o, "url", "connector.openDeepLink"),
  }),
  "connector.clearDeepLinkPrefill": () => ({
    kind: "connector.clearDeepLinkPrefill",
  }),
  "remote.projectCreate": (o) => ({
    kind: "remote.projectCreate",
    clusterId: optStr(o, "clusterId", "remote.projectCreate"),
    name: reqStr(o, "name", "remote.projectCreate"),
    instructions: optStr(o, "instructions", "remote.projectCreate"),
    localDirectoryIds: optStringArray(o, "localDirectoryIds", "remote.projectCreate"),
  }),
  "remote.threadCreate": (o) => ({
    kind: "remote.threadCreate",
    clusterId: optStr(o, "clusterId", "remote.threadCreate"),
    projectId: reqStr(o, "projectId", "remote.threadCreate"),
    parentSessionId: reqStr(o, "parentSessionId", "remote.threadCreate"),
    title: reqStr(o, "title", "remote.threadCreate"),
    objective: reqStr(o, "objective", "remote.threadCreate"),
  }),
};
