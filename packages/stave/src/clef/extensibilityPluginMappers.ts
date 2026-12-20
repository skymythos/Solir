import {
  PluginConnectionState as PbPluginConnectionState,
  type PluginActionResponse,
  type PluginActionResultItem,
  type PluginConfigFieldItem,
  type PluginConfigFieldKind,
  type PluginConfigFieldSpec,
  type PluginConnectionStateName,
  type PluginRuntimeStatus,
  type PluginRuntimeStatusItem,
  type PluginTestConnectionResponse,
  type PluginTestConnectionResultItem,
} from "@solir/protocol";

const PLUGIN_CONNECTION_STATE_MAP: Readonly<Record<number, PluginConnectionStateName>> = {
  [PbPluginConnectionState.UNCONFIGURED]: "unconfigured",
  [PbPluginConnectionState.DISCONNECTED]: "disconnected",
  [PbPluginConnectionState.CONNECTING]: "connecting",
  [PbPluginConnectionState.CONNECTED]: "connected",
  [PbPluginConnectionState.AUTH_ERROR]: "auth_error",
  [PbPluginConnectionState.ERROR]: "error",
};

const PLUGIN_CONFIG_KIND_MAP: Readonly<Record<string, PluginConfigFieldKind>> = {
  text: "text",
  secret: "secret",
  select: "select",
  toggle: "toggle",
  string_list: "string_list",
};

export function mapPluginConfigField(
  pb: PluginConfigFieldSpec,
  pluginId: string
): PluginConfigFieldItem {
  const prefix = "solir.plugin." + pluginId.replace(/^solir\./, "") + ".";
  if (pb.kind === "secret" && !pb.keychainRef.startsWith(prefix))
    throw new Error("Invalid plugin credential reference");
  return {
    key: pb.key,
    labelKey: pb.labelKey,
    descriptionKey: pb.descriptionKey || undefined,
    kind: PLUGIN_CONFIG_KIND_MAP[pb.kind] ?? "text",
    keychainRef: pb.keychainRef || undefined,
    required: pb.required,
    defaultValue: pb.defaultValue || undefined,
    placeholder: pb.placeholder || undefined,
    options: [...pb.options],
  };
}

export function mapPluginRuntimeStatus(
  pb?: PluginRuntimeStatus
): PluginRuntimeStatusItem | undefined {
  if (!pb) return undefined;
  return {
    state: PLUGIN_CONNECTION_STATE_MAP[pb.state] ?? "unconfigured",
    accountLabel: pb.accountLabel || undefined,
    lastConnectedUnixMs: Number(pb.lastConnectedUnixMs),
    lastError: pb.lastError || undefined,
    registeredTools: [...pb.registeredTools],
    configuredRefs: { ...pb.configuredRefs },
  };
}

export function mapPluginTestConnectionResult(
  pb: PluginTestConnectionResponse
): PluginTestConnectionResultItem {
  return {
    pluginId: pb.pluginId,
    ok: pb.ok,
    state: PLUGIN_CONNECTION_STATE_MAP[pb.state] ?? "error",
    accountLabel: pb.accountLabel || undefined,
    message: pb.message || undefined,
  };
}

export function mapPluginActionResult(pb: PluginActionResponse): PluginActionResultItem {
  return {
    pluginId: pb.pluginId,
    ok: pb.ok,
    message: pb.message || undefined,
    resultJson: pb.resultJson || undefined,
  };
}
